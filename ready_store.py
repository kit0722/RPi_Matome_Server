"""Durable publication gate. Only validated, complete local snapshots are visible."""
import hashlib
import io
import math
import html
import urllib.parse
import json
import os
import re
import sqlite3
import stat
import threading
import time
import unicodedata
import uuid
from collections import OrderedDict
from contextlib import contextmanager, nullcontext
from pathlib import Path
from html.parser import HTMLParser

SCHEMA = 33
VIEW_SCHEMA_MIN = 33


def restore_image_fallbacks(markup):
    """A worker's ephemeral loopback proxy cannot be opened on the viewer."""
    if 'prepared-image-fallback' not in markup:
        return markup
    def restore(match):
        try:
            raw=urllib.parse.unquote_plus(html.unescape(match[2]))
            url=urllib.parse.urlsplit(raw)
            if url.scheme in ('http','https') and url.hostname and not url.username and not url.password:
                return match[1]+html.escape(raw,quote=True)+'"'
        except ValueError:
            pass
        return match[1]+'#"'
    return re.sub(r'(<a class="prepared-image-fallback" href=")http://127\.0\.0\.1:\d+/api/proxy\?url=([^"&]*)"',restore,markup)
# v0.1.231: 500 committed + 500 visible new + configurable hidden standby.
MAX_BODY_CACHE = 500
MAX_NEW_BUFFER = 500
# Swap one completed batch without exposing a partially filled buffer.
STANDBY_BATCH = 2
STANDBY_INTERVAL_SECONDS = 5
FULL_BUFFER_SWAP_BATCH = 20
FULL_BUFFER_SWAP_INTERVAL_SECONDS = 30
STANDBY_CHOICES = (500, 1000, 1500, 2000, 2500, 3000)
DEFAULT_STANDBY = 1000
MAX_STANDBY = max(STANDBY_CHOICES)
MAX_PUBLISHED = MAX_BODY_CACHE + MAX_NEW_BUFFER + MAX_STANDBY
MAX_DISCOVERY = MAX_PUBLISHED

# Titles are observation hints only. Retain the established 48-hour/7-day
# comparison windows and 30-day audit log, independently of publication.
TOPIC_DUP_WINDOW_MS = 48 * 60 * 60 * 1000
TOPIC_OBSERVE_WINDOW_MS = 7 * 24 * 60 * 60 * 1000
TOPIC_AUDIT_RETENTION_MS = 30 * 24 * 60 * 60 * 1000
TOPIC_PREFIX_RE = re.compile(r'^(?:(?:【|\[|（|\()?(?:悲報|朗報|速報|画像|動画|衝撃|緊急|炎上|話題|驚愕|注意|困惑|疑問|唖然|愕然)(?:】|\]|）|\))?[!！?？:：\s]*)+', re.I)


def _topic_normalize(title):
    s = str(title or '').replace('\u00a0', ' ').strip()
    try:
        s = unicodedata.normalize('NFKC', s)
    except Exception:
        pass
    s = s.lower()
    while True:
        n = TOPIC_PREFIX_RE.sub('', s)
        if n == s:
            break
        s = n
    s = re.sub(r'[wｗ]{2,}', '', s, flags=re.I)
    out = []
    for ch in s:
        if ch == '_' or ch.isspace():
            continue
        cat = unicodedata.category(ch)
        if cat and cat[0] in ('P', 'S', 'Z'):
            continue
        out.append(ch)
    return ''.join(out)


def _topic_fuzzy_form(s):
    x = str(s or '')
    x = re.sub(r'(?:さん|ちゃん|くん|君|氏|様)', '', x)
    x = re.sub(r'(?:いたしました|致しました)', 'した', x)
    x = x.replace('しました', 'した')
    x = re.sub(r'(?:いたします|致します)', 'する', x)
    x = x.replace('します', 'する')
    x = re.sub(r'(?:なお|ちなみに|ただし)', '', x)
    x = re.sub(r'(?:ガチで|まじで|マジで|マジに|ガチに)', '', x)
    return re.sub(r'[はがをにへともで]', '', x)


def _topic_bigram_dice(a, b):
    if a == b:
        return 1.0
    if len(a) < 2 or len(b) < 2:
        return 0.0
    aa = {a[i:i+2] for i in range(len(a)-1)}
    bb = {b[i:i+2] for i in range(len(b)-1)}
    return (2.0 * len(aa & bb)) / float(len(aa) + len(bb) or 1)


def _topic_numbers(s):
    # NFKC has already normalized full-width digits.  If both titles contain
    # explicit numbers and those values differ, keep both: price/age/count/date
    # differences can change the meaning of an article.
    return tuple(sorted(re.findall(r'\d+(?:\.\d+)?', str(s or ''))))


TOPIC_NEGATION_RE = re.compile(r'(?:ない|なし|無し|せず|しない|できない|なかった|ません|未確認|否定)')


def _topic_important_conflict(norm_a, norm_b):
    nums_a, nums_b = _topic_numbers(norm_a), _topic_numbers(norm_b)
    if nums_a and nums_b and nums_a != nums_b:
        return ('important_number_conflict', {'candidate_numbers':list(nums_a),'matched_numbers':list(nums_b)})
    neg_a = bool(TOPIC_NEGATION_RE.search(str(norm_a or '')))
    neg_b = bool(TOPIC_NEGATION_RE.search(str(norm_b or '')))
    if neg_a != neg_b:
        return ('negation_conflict', {'candidate_negation':neg_a,'matched_negation':neg_b})
    return None


def _topic_match(norm_a, norm_b, protect_important=True):
    if not norm_a or not norm_b:
        return None
    if protect_important and _topic_important_conflict(norm_a, norm_b):
        return None
    if norm_a == norm_b:
        return {'reason':'normalized_exact','score':1.0}
    min_len = min(len(norm_a), len(norm_b))
    max_len = max(len(norm_a), len(norm_b))
    if min_len < 8:
        return None
    ratio = min_len / float(max_len or 1)
    if min_len >= 10 and ratio >= 0.78 and (norm_a in norm_b or norm_b in norm_a):
        return {'reason':'containment','score':1.0}
    if ratio < 0.82 or norm_a[:3] != norm_b[:3]:
        return None
    score = _topic_bigram_dice(_topic_fuzzy_form(norm_a), _topic_fuzzy_form(norm_b))
    if score >= 0.86:
        return {'reason':'dice','score':score}
    return None
MAX_RETRY_ATTEMPTS = 5
RETRY_BASE_SECONDS = 15
RETRY_MAX_SECONDS = 300
# The exact bytes were verified against saved files and the service's
# removal notice. Other PNGs with identical dimensions are valid photos.
REMOVED_IMAGE_SHA256 = '9b5936f4006146e4e1e9025b474c02863c0b5614132ad40db4b925a10e8bfbb9'


def is_removal_asset(path):
    return isinstance(path, str) and path.startswith('/prepared/assets/'+REMOVED_IMAGE_SHA256+'.')


ASSET_RE = re.compile(r"^/prepared/assets/([a-f0-9]{64}\.[a-z0-9]{1,8})$")


# The comparison is over the published article, never the reader-comment stream.
# All tokens are local, fixed size, and indexed. No full-table text scan on publish.
def _publisher_listing(url):
    # On these two Livedoor publications the root query paginates the blog.
    # Keep WordPress permalinks and queries on actual article paths intact.
    address = _story_address(url)
    # Comment pagination supplies the parent article. It isn't a second
    # story even if the page has a title, date and an HTTP success status.
    return bool(re.fullmatch(r'(?:negisoku\.com|rabitsokuhou\.2chblog\.jp)\?p=[0-9]+', address)
                or re.match(r'blog\.esuteru\.com/(?:lite/)?archives/[0-9]+/comments(?:[/?]|$)', address))


def _damaged_text(text, minimum):
    if not text or '\ufffd' not in text:
        return False
    marks = text.count('\ufffd')
    return marks >= minimum and marks * 5 >= len(''.join(text.split()))


def _story_address(raw):
    try:
        u = urllib.parse.urlsplit(str(raw or ''))
        if u.scheme not in ('http', 'https') or not u.hostname or u.username or u.password:
            return ''
        query = [(k, v) for k, v in urllib.parse.parse_qsl(u.query, keep_blank_values=True)
                 if not re.match(r'^(?:utm_.+|ref|referrer|fbclid|gclid|yclid|from)$', k, re.I)]
        host = re.sub('^www[.]', '', u.hostname)
        if u.port and u.port not in (80, 443):
            host += ':' + str(u.port)
        return host + u.path.rstrip('/') + ('?' + urllib.parse.urlencode(sorted(query)) if query else '')
    except (ValueError, UnicodeError):
        return ''


def _story_hash(value):
    return hashlib.sha256(value.encode()).hexdigest()[:24]


def _lost_media(warning):
    # A known photo or movie in a later reply is still article content.
    # Optional link previews and poster errors remain separate diagnostics.
    return (isinstance(warning, dict) and warning.get('completed') is False and
            (warning.get('required_reply') or
             warning.get('media_type') in ('image', 'gif', 'x-image', 'x-video', 'video',
                                           'instagram-image', 'instagram-post')))


class _StoryText(HTMLParser):
    """One pass over inert, prepared markup. A video poster is not a second photo."""
    HIDDEN = re.compile(r'(?:^|;)\s*(?:display\s*:\s*none|visibility\s*:\s*hidden)\b', re.I)
    VOID = frozenset('area base br col embed hr img input link meta param source track wbr'.split())
    BLOCK = frozenset('div blockquote p dd dt pre li section h1 h2 h3 article br tr'.split())
    IGNORE = frozenset(('reply-meta', 'mobile-thread-meta', 'gossip-reply-meta', 'site-feedback-section',
                        'site-feedback-card', 'site-feedback-heading', 'prepared-video', 'youtube-inline-card',
                        'instagram-static-fallback', 'prepared-image-fallback', 'multi-page-divider'))

    def __init__(self):
        super().__init__(convert_charrefs=True)
        self.parts, self.stack, self.images, self.players = [], [], set(), set()
        self.comments = self.replies = self.suppressed = self.missing = 0
        self.visual = self.literal = False
        self.post_bodies, self.stamps = set(), set()
        self.legacy_units = 0

    def handle_starttag(self, tag, attrs):
        if not attrs and tag in ('br', 'div', 'span', 'p', 'b', 'strong'):
            if not self.suppressed and tag in self.BLOCK:
                self.parts.append('\n')
            if tag != 'br':
                self.stack.append((tag, False, None, False))
            return {}, frozenset(), False
        a = dict(attrs)
        cls = set((a.get('class') or '').split())
        style = a.get('style')
        invisible = ('hidden' in a or a.get('aria-hidden') == 'true' or
                     tag in ('style', 'template', 'noscript', 'script', 'nav', 'footer', 'form', 'button') or
                     (style and self.HIDDEN.search(style)))
        if 'site-feedback-card' in cls:
            self.comments += 1
        if not self.suppressed and not invisible:
            if tag in ('video','audio','svg','canvas') or 'prepared-video' in cls or 'youtube-inline-card' in cls:
                self.visual = True
            if tag == 'img':
                path = a.get('data-prepared-gif') or a.get('src')
                if is_removal_asset(path):
                    self.missing += 1
                elif path and ASSET_RE.fullmatch(path):
                    self.images.add(path)
            if 'prepared-image-fallback' in cls or 'instagram-static-fallback' in cls:
                self.missing += 1
            if 'youtube-inline-card' in cls and a.get('data-youtube-id'):
                self.players.add('y:' + a['data-youtube-id'])
            if 'prepared-video' in cls and a.get('data-video-key'):
                self.players.add('v:' + a['data-video-key'])
            if a.get('data-reader-post'):
                self.replies += 1
            elif 'data-gossip-reply-unit' in a:
                self.legacy_units += 1
            if tag in self.BLOCK:
                self.parts.append('\n')
        if tag not in self.VOID:
            skip = bool(invisible or not self.IGNORE.isdisjoint(cls) or 'data-reader-head' in a)
            # Capture short replies separately. Counting text lines alone
            # favors long quotations and misses terse discussions.
            start = len(self.parts) if not skip and not self.suppressed and (
                a.get('data-reader-post') or 'data-gossip-reply-unit' in a) else None
            meta = not self.suppressed and not invisible and 'data-reader-head' in a
            self.stack.append((tag, skip, start, meta))
            self.suppressed += skip
        return a, cls, invisible

    def handle_endtag(self, tag):
        if tag in self.VOID:
            return
        # Well-formed articles usually close the top element. Retain
        # HTML recovery semantics for an unmatched or misnested tag.
        index = len(self.stack) - 1
        while index >= 0 and self.stack[index][0] != tag:
            index -= 1
        if index >= 0:
            while len(self.stack) > index:
                _, skipped, start, _ = self.stack.pop()
                self.suppressed -= skipped
                if start is not None:
                    text = unicodedata.normalize('NFKC', ''.join(self.parts[start:])).casefold()
                    text = re.sub(r'https?://[^\s<>]+|>>\s*\d{1,6}', '', text)
                    text = re.sub(r'[\W_]+', '', text)
                    if len(text)>=5 and len(set(text))>=4:
                        self.post_bodies.add(_story_hash(text))
        if not self.suppressed and tag in self.BLOCK:
            self.parts.append('\n')

    def handle_data(self, data):
        if self.suppressed and self.stack and self.stack[-1][3]:
            # Full date and time to the second. Ignore standalone day labels,
            # names and IDs. Reader comments have a separate namespace.
            m = re.search(r'(\d{2,4}/\d{1,2}/\d{1,2})(?:\([^)]+\))?\s*(\d{1,2}:\d\d:\d\d(?:\.\d+)?)', data)
            if m:
                self.stamps.add(_story_hash(m[1]+' '+m[2]))
        if not self.suppressed:
            self.parts.append(data)
            if not self.literal and re.search(r'[^\s\u200b-\u200f\ufeff\u2060]',data):
                self.literal = True

    def profile(self, url, snapshot):
        original = ''.join(self.parts)
        self.damaged = _damaged_text(snapshot.get('title'), 4) or _damaged_text(original, 12)
        text = unicodedata.normalize('NFKC', original).casefold()
        quality = snapshot.get('quality') or {}
        ref = quality.get('forum_ref')
        thread = (_story_hash(ref) if isinstance(ref,str) and
                  re.fullmatch(r'(?:ch|open)/[\w-]{1,50}/[0-9]{8,15}', ref, re.ASCII) else '')
        if thread and not self.stamps:
            # A few older layouts do not split the label and body. Only
            # numbered, timestamped lines within an attributed forum article
            # can supplement posts. Feedback was excluded by the parser.
            for m in re.finditer(r'(?m)^[ \t]*\d{1,6}[ \t]*(?:名前[ \t]*)?:[^\n]{0,100}?'
                                 r'(\d{2,4}/\d{1,2}/\d{1,2})(?:\([^) \n]{1,8}\))?[ \t]*'
                                 r'(\d{1,2}:\d\d:\d\d(?:\.\d+)?)', text[:60000]):
                self.stamps.add(_story_hash(m[1]+' '+m[2]))
        text = re.sub(r'(?im)^\s*\d{1,6}\s*[:：]\s*.{0,90}?\d{2,4}/\d\d?/\d\d?.{0,26}?\d\d?:\d\d(?::\d\d(?:\.\d+)?)?(?:\s*ID:\S+)?', '', text)
        text = re.sub(r'https?://[a-z0-9./_%#?&=+~:@!\-]+', '', text)
        lines = [re.sub(r'[\W_]+', '', line) for line in text.splitlines()]
        body = ''.join(lines)
        words = len(body)
        title = _topic_normalize(snapshot.get('title') or '')[:210]
        # Exact body, distinct response snippets, overlapping text and shared
        # photos. Images include only files actually referenced in the article.
        strength = len(set(body[:1400]))
        exact = _story_hash(body) if words >= 40 and strength >= 14 else ''
        responses = sorted({_story_hash(s) for s in lines if len(s) >= 14 and len(set(s)) >= 8})[:40]
        # Sampling by character instead of offset survives a different lead,
        # header layout or reply order. Cap both work and retained samples.
        chunks = set()
        if words >= 110 and strength >= 20:
            for i, char in enumerate(body[:12000]):
                if ord(char) % 9 == 0 and i + 14 <= words:
                    piece = body[i:i+14]
                    if len(set(piece)) >= 7:
                        chunks.add(_story_hash(piece))
        photos = sorted({_story_hash(x) for x in self.images})[:32]
        players = {x for x in self.players if x.startswith('y:')}
        for v in snapshot.get('videos') or ():
            if isinstance(v, dict):
                value = _story_address(v.get('url'))
                if value:
                    players.add(value)
        issues = sum(isinstance(w, dict) and w.get('completed') is False for w in snapshot.get('warnings') or ())
        rep = max(self.replies or self.legacy_units, int((quality.get('forum') or {}).get('retained', 0)))
        host = (urllib.parse.urlsplit(url).hostname or '').lower().removeprefix('www.')
        # Older snapshots from these templates sometimes contain only the
        # common navigation panel or the same short lead on different URLs.
        # They may remain readable while being rebuilt, but are not evidence
        # for retiring another article.
        ambiguous = not quality and host in ('digital-thread.com', 'honwaka2ch.livedoor.biz',
                                            '2chcopipe.com', 'news4vip.livedoor.biz')
        address = _story_address(url)
        # Only an explicit, validated article redirect is an alias. A redirect
        # to a site's home page or consent screen is not a common article.
        endpoint = _story_address(snapshot.get('original_url'))
        if (host == 'alfalfalfa.com' and quality and
                re.fullmatch(r'alfalfalfa\.com/articles/\d+\.html', endpoint)):
            address = endpoint
        required_failed = any(_lost_media(w) for w in snapshot.get('warnings') or ())
        return dict(address=_story_hash(address), host=host, ambiguous=ambiguous, thread=thread,
                    posted=sorted(self.post_bodies)[:48], times=sorted(self.stamps)[:48], required_failed=required_failed,
                    title=title, exact=exact, words=words,
                    lines=responses, samples=sorted(chunks)[:40], images=photos,
                    players=sorted(map(_story_hash, players))[:16], replies=rep, comments=self.comments,
                    missing=self.missing, warnings=issues, rendered=bool(self.visual or self.literal or self.images or self.players))

    @classmethod
    def read(cls, url, snapshot):
        parser = cls()
        parser.feed(snapshot['html'])
        parser.close()
        return parser.profile(url, snapshot)


def _visible_text(text):
    return isinstance(text, str) and bool(text.strip() and re.search(r'[^\s\u200b-\u200d\u2060\ufeff]', text))


# Richness is evaluated only AFTER independent evidence of a
# duplicate. Reader text must never contribute to matching stories.
# Use the publication parser's visible comment boundaries and retain
# only a bounded total on disk. Old profiles have no such bonus.
class _PublicationCheck(_StoryText):
    content = False
    comment_text = None
    discussion = 0
    hidden = unit = card = 0
    body_seen = filled = False

    def __init__(self, assets, structured, ordered):
        super().__init__()
        self.assets = assets
        self.structured = structured
        self.ordered = ordered
        self.boundaries = []
        self.messages = set()

    def handle_data(self, data):
        super().handle_data(data)
        if not self.hidden and self.comment_text is not None and len(self.comment_text)<192:
            self.comment_text += data[:192-len(self.comment_text)]
        if not self.hidden and (not self.content or (self.unit and not self.filled)) and _visible_text(data):
            self.content = self.filled = True

    def handle_endtag(self, tag):
        super().handle_endtag(tag)
        depth = len(self.stack)
        if self.hidden > depth:
            self.hidden = 0
        if self.unit > depth:
            if not self.filled:
                raise ValueError('記事品質: 読者コメントまたはレスの本文が空です')
            if self.comment_text is not None:
                text = unicodedata.normalize('NFKC', self.comment_text).casefold()
                text = re.sub(r'https?://[^\s<>]+|>>\s*\d{1,6}', '', text)
                text = re.sub(r'[\W_]+', '', text)
                if len(text)>=6 and len(set(text))>=4 and text not in self.messages:
                    self.messages.add(text)
                    self.discussion += min(len(text), 36) // 3
                self.comment_text = None
            self.unit = 0
        if self.card > depth:
            if not self.body_seen:
                raise ValueError('記事品質: 読者コメントの本文がありません')
            self.card = 0

    def handle_starttag(self, tag, attrs):
        attrs, classes, invisible = super().handle_starttag(tag, attrs)
        depth = len(self.stack)
        if invisible and not self.hidden and tag not in self.VOID:
            self.hidden = depth
        if tag in ('script','iframe','object','embed','base','link','meta') or (attrs and any(
                k.startswith('on') or k in ('srcdoc','ping','background') for k in attrs)):
            raise ValueError('active/unprepared element: '+tag)
        if not attrs and tag not in ('video','audio','svg','canvas'):
            return
        for field in ('data-reader-head', 'data-reader-post'):
            if field in attrs:
                self.boundaries.append((field, attrs[field]))
        for key in ('src','poster','data-prepared-gif','data-prepared-poster'):
            if attrs.get(key) and attrs[key] not in self.assets:
                raise ValueError('unprepared media reference: '+attrs[key])
        if attrs.get('srcset') or ('url(' in (attrs.get('style') or '').lower()):
            raise ValueError('unprepared media alternative')
        # A header, author name or neighbouring reply cannot satisfy an
        # empty post. Only check records produced by the structured
        # extractor. Imported unmarked HTML has no such boundaries.
        if self.structured and 'site-feedback-card' in classes:
            if self.card or self.unit or self.hidden or tag in self.VOID:
                raise ValueError('記事品質: 読者コメントの枠が不正です')
            self.card = depth
            self.body_seen = False
        comment = self.structured and 'site-feedback-body' in classes
        if comment:
            if not self.card or self.body_seen or depth != self.card+1:
                raise ValueError('記事品質: 読者コメントの本文の対応が不正です')
            self.body_seen = True
            if self.discussion<600:
                self.comment_text = ''
        if comment or (self.ordered and 'data-reader-post' in attrs):
            if self.hidden or self.unit or tag in self.VOID or (self.card and not comment):
                raise ValueError('記事品質: 読者コメントまたはレスの枠が不正です')
            self.unit, self.filled = depth, False
        if not self.hidden and not invisible and (tag in ('video','audio','svg','canvas') or
                (tag=='img' and (attrs.get('src') or attrs.get('data-prepared-gif'))) or
                'prepared-video' in classes or 'youtube-inline-card' in classes):
            self.content = self.filled = True


def _story_tokens(p):
    yield 'u' + p['address']
    if p.get('thread'):
        yield 'r' + p['thread']
    if p['exact']:
        yield 'e' + p['exact']
    if len(p['title']) >= 6:
        yield 't' + _story_hash(p['title'])
    for field, prefix in (('images', 'i'), ('players', 'v'), ('lines', 'l'), ('samples', 's')):
        for digest in p[field][:12]:
            yield prefix + digest
    for field, prefix in (('posted', 'p'), ('times', 'd')):
        for digest in p.get(field, ())[:8]:
            yield prefix + digest


def _story_richness(p):
    return (min(40000, p['words']) + min(160, p['replies']) * 42 + len(p['images']) * 240 +
            len(p['players']) * 380 + min(300, p['comments']) * 6 +
            min(600, p.get('discussion', 0)) - min(p['warnings'], 30) * 100)


def _photo_pair_possible(a, b):
    # A file comparison is the last step, never a way to nominate a pair.
    # Both the selected messages and their timestamps must independently
    # support a repost. Exclude mixed videos and unrelated threads.
    if (not a.get('images') or not b.get('images') or
            max(len(a['images']), len(b['images'])) > 26 or
            len(a['images']) + len(b['images']) > 40 or
            a.get('players') or b.get('players') or
            a.get('ambiguous') or b.get('ambiguous') or
            a.get('thread') and b.get('thread') and a['thread']!=b['thread']):
        return False
    def shared(key, minimum, fraction):
        left, right = set(a.get(key, ())), set(b.get(key, ()))
        return len(left & right) >= max(minimum, min(len(left),len(right))*fraction)
    if a.get('thread') and a['thread']==b.get('thread'):
        return shared('posted',10,.72) and shared('times',12,.72)
    if a['host']==b['host'] or _topic_important_conflict(a['title'],b['title']):
        return False
    if len(a['images'])==len(b['images'])==1:
        return shared('posted',14,.85) and shared('times',14,.90)
    # A missing citation needs stronger evidence than related titles.
    # The exact cover alone is insufficient. Every other image in the
    # smaller set must also be accounted for by _same_album.
    return (min(len(a['images']),len(b['images'])) >= 2 and
            bool(set(a['images']).intersection(b['images'])) and
            shared('posted',18,.75) and shared('times',18,.75))


def _same_album(left, right, preview):
    """One-to-one match of the shorter album. No unmatched or reused prints."""
    if not left or not right:
        return False
    if len(left)>len(right):
        left, right=right, left
    todo=set(right)-set(left)
    for key in sorted(set(left)-set(right)):
        sample=preview(key)
        if not sample:
            return False
        ratio, rgb=sample
        best, which = None, None
        for other in sorted(todo):
            check=preview(other)
            if not check or abs(ratio/check[0]-1)>.015:
                continue
            # The existing encoded bytes may differ after resizing or JPEG
            # recompression. Reject color changes and localized replacements.
            delta=[abs(u-v) for u,v in zip(rgb,check[1])]
            cost=sum(delta)
            if cost<=len(delta)*1.8 and max(delta)<=24 and (best is None or cost<best):
                best, which = cost, other
        if which is None:
            return False
        todo.remove(which)
    return True


def _story_match(a, b):
    # Exact URL aliases are decisive. A title, similarity score or a shared
    # quote/hero image on its own is never sufficient for cross-site removal.
    if a['address'] == b['address'] and a['address'] != _story_hash(''):
        return 'url'
    if a.get('ambiguous') or b.get('ambiguous'):
        return ''
    def shared(key):
        left, right = a.get(key, ()), b.get(key, ())
        count = len(set(left).intersection(right))
        shorter = min(len(left), len(right))
        return count, count / max(1, shorter), shorter

    # An article can reuse the exact same introduction or transcript for
    # different galleries. A common cover is not agreement on the album.
    if min(len(a['images']),len(b['images']))>=2 and shared('images')[1]<.75:
        return ''
    if a['players'] and b['players'] and not set(a['players']).intersection(b['players']):
        return ''
    messages, coverage, message_count = shared('posted')
    stamps, synchronized, stamp_count = shared('times')
    if a.get('thread') and a.get('thread') == b.get('thread'):
        # A common citation alone is never a reason to retire anything.
        # Titles sometimes describe different aspects of the same thread.
        # Disjoint galleries and incompatible videos remain separate.
        same_media = (set(a['players']) <= set(b['players']) or set(b['players']) <= set(a['players']))
        galleries = min(len(a['images']),len(b['images']))>1
        same_images = (not galleries or shared('images')[1]>=.75)
        if same_media and same_images:
            if (a['exact'] and a['exact']==b['exact'] and coverage==1 and messages>=8 and
                    a['images']==b['images'] and a['players']==b['players'] and
                    (not stamp_count or synchronized>=.95)):
                return 'cited_body'
            equal_lines, part_ratio, _ = shared('lines')
            # Require evidence in the posts as well as their dates. Avoid
            # comparing two essays which merely quote the same news item.
            if stamps>=10 and synchronized>=.8 and (
                (messages>=8 and coverage>=.75) or
                (not message_count and equal_lines>=8 and part_ratio>=.60)):
                return 'cited_replies'
            if not stamp_count and messages>=12 and coverage>=.9 and equal_lines>=8 and part_ratio>=.75:
                return 'cited_posts'
    common = (messages >= 7 and coverage >= .68 and stamps >= 8 and synchronized >= .72)
    overwhelming = (messages >= 10 and coverage >= .80 and stamps >= 10 and synchronized >= .94)
    # A repeated image thread can have almost no text. A complete, identical
    # set of photos plus the same dated conversation and independent captions
    # distinguish it from another issue with the same cover art.
    if (stamp_count >= 10 and synchronized >= .95 and messages >= 3 and coverage >= .95 and
            len(a['images']) >= 5 and a['images']==b['images'] and a['players']==b['players'] and
            max(a['words'], b['words']) <= 180):
        return 'dated_gallery'
    # Conflicting issue numbers and negations are protected except when the
    # same timestamped conversation appears under two editorial headlines.
    if _topic_important_conflict(a['title'], b['title']) and not overwhelming:
        return ''
    same = bool(_topic_match(a['title'], b['title']))
    if a.get('host') and a.get('host') == b.get('host') and not (same or overwhelming):
        # Identical layouts, announcements and navigation text can be much
        # longer than a short photo post. Preserve independent issue titles.
        return ''
    pics = len(set(a['images']).intersection(b['images']))
    movies = len(set(a['players']).intersection(b['players']))
    words = min(a['words'], b['words'])
    media_conflict = any(a[f] and b[f] and not set(a[f]).intersection(b[f]) for f in ('images', 'players'))
    if stamp_count >= 6 and synchronized < .40:
        return ''
    if message_count >= 7 and coverage < .50 and synchronized < .70:
        return ''
    # A differently hosted editorial image should not defeat a near-exact
    # conversation. Preserve conflicting multi-image and video selections.
    same_conversation = (overwhelming and coverage >= .90 and messages >= 12 and
                         stamps >= 12 and not a['players'] and not b['players'] and
                         min(len(a['images']), len(b['images'])) <= 1 and
                         max(len(a['images']), len(b['images'])) <= 3)
    if common and words >= 85 and (not media_conflict or same_conversation or (
            overwhelming and coverage >= .90 and not a['players'] and not b['players'] and
            max(len(a['images']),len(b['images'])) <= 2)):
        return 'timed_posts'
    if a['exact'] and a['exact'] == b['exact'] and (same or words >= 130 or pics or movies):
        if not media_conflict or words >= 400:
            return 'body'
    if same and not media_conflict and words < 75 and (pics >= 3 or movies >= 2 or (movies and pics)):
        if words < 18 and max(a['words'], b['words']) < 75:
            return 'gallery'
    if words < 110 or media_conflict:
        return ''
    # Longer quotations alone overstate similarity when editors pick
    # different short replies. Without enough corroborating dates, require
    # the same post coverage as for a timestamped conversation.
    if message_count >= 7 and coverage < .68 and (stamps < 8 or synchronized < .72):
        return ''
    snippets = set(a['samples']).intersection(b['samples'])
    shorter = min(len(a['samples']), len(b['samples']))
    posts = len(set(a['lines']).intersection(b['lines']))
    parts = min(len(a['lines']), len(b['lines']))
    # A long news quote followed by unrelated discussions is not a repost.
    if parts >= 5 and posts < max(3, parts * .55):
        return ''
    if posts >= 5 and posts >= .78 * parts and (same or pics or movies or posts >= 8):
        return 'replies'
    if len(snippets) >= 11 and len(snippets) >= .80 * shorter and (posts >= 3 or pics or movies):
        if same or (posts >= 4 and len(snippets) >= .86 * shorter):
            return 'content'
    return ''


def _nonempty_file(path):
    import stat
    info=path.stat()
    return stat.S_ISREG(info.st_mode) and info.st_size>0


class _PreparationBatch:
    """Keep WAL available for one active run. No transaction or writer is retained."""
    def __init__(self,store):
        self.store=store
        self.reader=None
        self.retry_at=0.

    def begin(self):
        if self.reader is not None or time.monotonic()<self.retry_at:
            return
        try:
            self.reader=self.store.open_viewer_reader()
        except (sqlite3.Error,OSError):
            # This optimization is optional. Avoid retrying on every article.
            self.retry_at=time.monotonic()+60

    def close(self):
        reader,self.reader=self.reader,None
        if reader is not None:
            reader.close()


class ReadyStore:
    # Budget measured in serialized bytes in addition to the entry count.
    # Larger bodies are still served and revision-checked on every read.
    ARTICLE_CACHE_BYTES = 4 * 1024 * 1024
    ARTICLE_CACHE_ENTRIES = 32

    def __init__(self, cache):
        self.root = Path(cache) / 'prepared'
        self.assets = self.root / 'assets'
        self.bodies = self.root / 'bodies'
        self.mobile = self.root / 'mobile'
        self.assets.mkdir(parents=True, exist_ok=True)
        self.bodies.mkdir(exist_ok=True)
        self.mobile.mkdir(exist_ok=True)
        self.db = self.root / 'ready.sqlite3'
        # BEGIN IMMEDIATE serializes publishers. Bridge the brief gap between
        # a successful commit and publishing its monotonic timestamp to other
        # threads in this server. Store just one entry per interval.
        self._release_clock_lock = threading.Lock()
        self._release_clock = {}
        self._article_cache = OrderedDict()
        self._article_cache_lock = threading.RLock()
        # Expensive ownership/GC scans must not run once per downloaded image.
        # A completed article still calls maintain() explicitly, while capacity probes
        # use this per-process throttle to avoid hammering SQLite + the SD card.
        self._maintain_lock = threading.RLock()
        self._maintain_last = 0.0
        with self.connect() as c:
            c.execute('PRAGMA journal_mode=WAL')
            c.executescript('''
                CREATE TABLE IF NOT EXISTS articles (
                  url TEXT PRIMARY KEY, item TEXT NOT NULL, source_time REAL NOT NULL,
                  ready_time REAL, state TEXT NOT NULL DEFAULT 'pending',
                  attempts INTEGER NOT NULL DEFAULT 0, retry_at REAL NOT NULL DEFAULT 0,
                  body_file TEXT, assets TEXT, title TEXT, thumb TEXT, error TEXT, view_until REAL NOT NULL DEFAULT 0,
                  schema_version INTEGER NOT NULL DEFAULT 33, legacy_public_time REAL NOT NULL DEFAULT 0,
                  revision TEXT NOT NULL DEFAULT '', release_time REAL NOT NULL DEFAULT 0);
                CREATE INDEX IF NOT EXISTS disabled_topic_urls ON articles(url)
                    WHERE state IN ('evicted','retired') AND substr(error,1,6)='許可サイト外';
                CREATE INDEX IF NOT EXISTS ready_order ON articles(state,ready_time DESC);
                CREATE INDEX IF NOT EXISTS queue_due ON articles(state,retry_at,attempts,source_time DESC);
                CREATE TABLE IF NOT EXISTS replacement_slots (
                  url TEXT PRIMARY KEY, release_time REAL NOT NULL, ready_time REAL NOT NULL);
                CREATE TABLE IF NOT EXISTS article_fingerprints (
                  url TEXT PRIMARY KEY, revision TEXT NOT NULL, data TEXT NOT NULL);
                CREATE TABLE IF NOT EXISTS quality_review (
                  url TEXT PRIMARY KEY, revision TEXT NOT NULL, priority INTEGER NOT NULL);
                CREATE TABLE IF NOT EXISTS article_probes (
                  token TEXT NOT NULL, url TEXT NOT NULL, PRIMARY KEY(token,url)) WITHOUT ROWID;
                CREATE INDEX IF NOT EXISTS probes_on_url ON article_probes(url);
                CREATE TABLE IF NOT EXISTS superseded_bodies (
                  name TEXT PRIMARY KEY, stamp TEXT NOT NULL, collect_after REAL NOT NULL);
                CREATE TABLE IF NOT EXISTS retention_heads (
                  owner TEXT PRIMARY KEY, generation INTEGER NOT NULL, digest TEXT NOT NULL);
                CREATE TABLE IF NOT EXISTS article_owners (
                  owner TEXT NOT NULL, url TEXT NOT NULL, PRIMARY KEY(owner,url));
                CREATE INDEX IF NOT EXISTS retained_url ON article_owners(url);
                CREATE TABLE IF NOT EXISTS status (key TEXT PRIMARY KEY,value TEXT);
                CREATE TABLE IF NOT EXISTS asset_sources (url TEXT PRIMARY KEY,path TEXT NOT NULL,kind TEXT NOT NULL);
                CREATE INDEX IF NOT EXISTS asset_sources_path ON asset_sources(path);
                CREATE INDEX IF NOT EXISTS article_body_owner ON articles(body_file) WHERE body_file IS NOT NULL;
                CREATE TABLE IF NOT EXISTS asset_files (path TEXT PRIMARY KEY,size INTEGER NOT NULL);
                CREATE TABLE IF NOT EXISTS asset_claims (
                  article TEXT NOT NULL,path TEXT NOT NULL,touched REAL NOT NULL,
                  PRIMARY KEY(article,path));
                CREATE INDEX IF NOT EXISTS asset_claims_touched ON asset_claims(touched);
                CREATE TABLE IF NOT EXISTS capacity_reservations (
                  token TEXT PRIMARY KEY, bytes INTEGER NOT NULL, touched REAL NOT NULL);
                CREATE INDEX IF NOT EXISTS capacity_reservations_touched ON capacity_reservations(touched);
                CREATE TABLE IF NOT EXISTS raw_gc (url TEXT PRIMARY KEY);
                CREATE TABLE IF NOT EXISTS topic_history (
                  url TEXT PRIMARY KEY,title TEXT NOT NULL,norm TEXT NOT NULL,bucket2 TEXT NOT NULL,
                  source TEXT NOT NULL DEFAULT '',source_time REAL NOT NULL,
                  first_seen REAL NOT NULL,last_seen REAL NOT NULL);
                CREATE INDEX IF NOT EXISTS topic_history_bucket_time ON topic_history(bucket2,source_time DESC);
                CREATE INDEX IF NOT EXISTS topic_history_time ON topic_history(source_time DESC);
                CREATE TABLE IF NOT EXISTS topic_dedupe_log (
                  id INTEGER PRIMARY KEY AUTOINCREMENT,created_at REAL NOT NULL,action TEXT NOT NULL,
                  candidate_url TEXT NOT NULL,candidate_title TEXT NOT NULL,candidate_source TEXT NOT NULL DEFAULT '',candidate_time REAL NOT NULL,
                  matched_url TEXT NOT NULL,matched_title TEXT NOT NULL,matched_source TEXT NOT NULL DEFAULT '',matched_time REAL NOT NULL,
                  reason TEXT NOT NULL,score REAL NOT NULL DEFAULT 0,age_hours REAL NOT NULL DEFAULT 0,details TEXT NOT NULL DEFAULT '');
                CREATE INDEX IF NOT EXISTS topic_dedupe_log_created ON topic_dedupe_log(created_at DESC);
                CREATE TABLE IF NOT EXISTS shared_reads (
                  url TEXT PRIMARY KEY,read_at REAL NOT NULL);
                CREATE INDEX IF NOT EXISTS shared_reads_time ON shared_reads(read_at DESC);
            ''')
            cols={r['name'] for r in c.execute('PRAGMA table_info(articles)')}
            if 'legacy_public_time' not in cols:
                c.execute('ALTER TABLE articles ADD COLUMN legacy_public_time REAL NOT NULL DEFAULT 0')
            if 'revision' not in cols:
                c.execute("ALTER TABLE articles ADD COLUMN revision TEXT NOT NULL DEFAULT ''")
            release_added = False
            if 'release_time' not in cols:
                c.execute("ALTER TABLE articles ADD COLUMN release_time REAL NOT NULL DEFAULT 0")
                c.execute("""UPDATE articles SET release_time=COALESCE(ready_time,0)
                             WHERE body_file IS NOT NULL AND ready_time IS NOT NULL""")
                release_added = True
            # Old clients supplied no device ID. Preserve existing long list leases
            # on upgrade until those URLs are claimed by a durable viewer snapshot.
            if c.execute("INSERT OR IGNORE INTO status VALUES ('retention_migrated','true')").rowcount:
                c.execute("""INSERT OR IGNORE INTO article_owners SELECT 'upgrade',url FROM articles
                    WHERE state IN ('ready','retired','retry','preparing') AND body_file IS NOT NULL
                    AND (view_until>? OR (state='retired' AND view_until>0))""",(time.time()+600,))
            c.execute('CREATE INDEX IF NOT EXISTS articles_release_order ON articles(release_time DESC,url)')
            c.execute("""CREATE INDEX IF NOT EXISTS articles_standby_ready
              ON articles(source_time DESC,ready_time DESC,url)
              WHERE state='ready' AND release_time<=0
                AND body_file IS NOT NULL AND ready_time IS NOT NULL""")
            # v0.1.235: release_time is seconds everywhere. v0.1.234 standby
            # releases accidentally stored milliseconds; normalize any rows/cutoff
            # produced by that build before publication ordering is evaluated.
            c.execute("UPDATE articles SET release_time=release_time/1000.0 WHERE release_time>100000000000")
            bad_cutoff=c.execute("SELECT value FROM status WHERE key='new_buffer_cutoff'").fetchone()
            if bad_cutoff is not None:
                try:
                    bad_cutoff_value=float(json.loads(bad_cutoff['value']))
                except Exception:
                    bad_cutoff_value=0
                if bad_cutoff_value>100000000000:
                    c.execute('INSERT OR REPLACE INTO status(key,value) VALUES (?,?)',
                              ('new_buffer_cutoff',json.dumps(bad_cutoff_value/1000.0)))
            # Existing installations already have their committed 500-item cache.
            # Freeze its newest completion time as the buffer boundary on first v0.1.209 start.
            marker=c.execute("SELECT value FROM status WHERE key='new_buffer_cutoff'").fetchone()
            if marker is None:
                # A restart part way through the initial 500 is not completion.
                row=c.execute("""SELECT MAX(release_time) t, COUNT(*) n FROM articles
                    WHERE schema_version>=? AND body_file IS NOT NULL AND ready_time IS NOT NULL
                    AND release_time>0 AND state IN ('ready','retry','preparing')""",
                    (VIEW_SCHEMA_MIN,)).fetchone()
                if row['n'] >= MAX_BODY_CACHE and row['t']:
                    c.execute('INSERT INTO status(key,value) VALUES (?,?)',('new_buffer_cutoff',json.dumps(float(row['t']))))
                    marker=c.execute("SELECT value FROM status WHERE key='new_buffer_cutoff'").fetchone()
            # One-time migration: preserve at most 500 currently-visible new rows.
            # Older excess rows become hidden standby, never deleted.
            if release_added and marker is not None:
                try:
                    cutoff=float(json.loads(marker['value']))
                except Exception:
                    cutoff=0
                if cutoff>0:
                    excess=c.execute("""SELECT url FROM articles
                      WHERE schema_version>=? AND body_file IS NOT NULL AND ready_time IS NOT NULL
                        AND release_time>? AND state IN ('ready','retry','preparing')
                      ORDER BY release_time DESC,url LIMIT -1 OFFSET ?""",
                      (VIEW_SCHEMA_MIN,cutoff,MAX_NEW_BUFFER)).fetchall()
                    if excess:
                        c.executemany("UPDATE articles SET release_time=0 WHERE url=?",[(r['url'],) for r in excess])
            c.execute('INSERT OR IGNORE INTO status(key,value) VALUES (?,?)',('standby_target',json.dumps(DEFAULT_STANDBY)))
            self._topic_seed_history(c)
            c.execute('INSERT OR REPLACE INTO status(key,value) VALUES (?,?)',('topic_dedupe_policy_version',json.dumps(318)))

    @contextmanager
    def connect(self):
        c = sqlite3.connect(self.db, timeout=15)
        c.row_factory = sqlite3.Row
        try:
            c.execute('PRAGMA synchronous=NORMAL')
            with c:
                yield c
        finally:
            c.close()

    def preparation_batch(self):
        return _PreparationBatch(self)

    def open_viewer_reader(self):
        """Keep WAL open while the pump is active, without pinning a snapshot."""
        reader = sqlite3.connect(self.db.resolve().as_uri()+'?mode=ro', uri=True, timeout=.15)
        try:
            if reader.execute('PRAGMA journal_mode').fetchone()[0] != 'wal':
                raise sqlite3.OperationalError('viewer database is not in WAL mode')
            return reader
        except BaseException:
            reader.close()
            raise

    @staticmethod
    def atomic(path, data):
        tmp = path.with_name(path.name + '.' + uuid.uuid4().hex + '.tmp')
        try:
            with tmp.open('wb') as f:
                f.write(data)
                f.flush()
                os.fsync(f.fileno())
            os.replace(tmp, path)
        finally:
            tmp.unlink(missing_ok=True)

    def set_status(self, key, value):
        self.set_status_many({key:value})

    def set_status_many(self, values):
        """Publish activity and URL together. Repeated idle labels need no disk change."""
        rows=[(key,json.dumps(value,ensure_ascii=False)) for key,value in values.items()]
        if not rows:return
        with self.connect() as c:
            c.executemany("""INSERT INTO status(key,value) VALUES (?,?)
                ON CONFLICT(key) DO UPDATE SET value=excluded.value
                WHERE status.value IS NOT excluded.value""", rows)

    def mark_shared_reads(self, urls):
        """Persist shared read state without delaying article navigation."""
        clean=[];seen=set()
        for raw in urls or []:
            url=str(raw or '').strip()
            if not url.startswith(('http://','https://')) or url in seen:
                continue
            seen.add(url);clean.append(url)
            if len(clean)>=3000:
                break
        if not clean:
            return {'count':self.shared_read_count(),'updated_at':self.shared_read_updated_at()}
        now=time.time()
        now_ms=now*1000.0
        with self.connect() as c:
            c.executemany(
                "INSERT INTO shared_reads(url,read_at) VALUES (?,?) ON CONFLICT(url) DO UPDATE SET read_at=MAX(shared_reads.read_at,excluded.read_at)",
                [(u,now_ms) for u in clean])
            # Keep the same bounded history size as the old browser-only read list.
            c.execute("DELETE FROM shared_reads WHERE url NOT IN (SELECT url FROM shared_reads ORDER BY read_at DESC,url LIMIT 3000)")
            row=c.execute('SELECT COUNT(*) n,COALESCE(MAX(read_at),0) updated_at FROM shared_reads').fetchone()
            return {'count':int(row['n'] or 0),'updated_at':float(row['updated_at'] or 0)}

    def shared_read_state(self, since=0):
        """Return only read URLs newer than ``since`` for fast multi-device sync."""
        try: since=float(since or 0)
        except Exception: since=0.0
        with self.connect() as c:
            row=c.execute('SELECT COUNT(*) n,COALESCE(MAX(read_at),0) updated_at FROM shared_reads').fetchone()
            updated_at=float(row['updated_at'] or 0)
            rows=c.execute('SELECT url,read_at FROM shared_reads WHERE read_at>? ORDER BY read_at,url LIMIT 3000',(since,)).fetchall()
        return {
            'urls':[str(r['url']) for r in rows],
            'updated_at':updated_at,
            'count':int(row['n'] or 0),
        }

    def shared_read_count(self):
        with self.connect() as c:
            return int(c.execute('SELECT COUNT(*) FROM shared_reads').fetchone()[0] or 0)

    def shared_read_updated_at(self):
        with self.connect() as c:
            return float(c.execute('SELECT COALESCE(MAX(read_at),0) FROM shared_reads').fetchone()[0] or 0)

    def status(self):
        with self.connect() as c:
            result = {r['key']: json.loads(r['value']) for r in c.execute('SELECT * FROM status')}
            result['counts'] = {r['state']: r['n'] for r in c.execute('SELECT state,COUNT(*) n FROM articles GROUP BY state')}
        return result

    def _topic_seed_history(self, c):
        now_ms = time.time() * 1000.0
        cutoff = now_ms - TOPIC_OBSERVE_WINDOW_MS
        rows = c.execute("""SELECT url,item,source_time,state FROM articles
                            WHERE source_time>=? AND state='ready'""", (cutoff,)).fetchall()
        for row in rows:
            try:
                item = json.loads(row['item'])
            except Exception:
                continue
            title = str(item.get('title') or '')
            norm = _topic_normalize(title)
            if not norm:
                continue
            source = str(item.get('source') or '')
            seen = now_ms
            c.execute("""INSERT INTO topic_history(url,title,norm,bucket2,source,source_time,first_seen,last_seen)
                         VALUES (?,?,?,?,?,?,?,?)
                         ON CONFLICT(url) DO UPDATE SET title=excluded.title,norm=excluded.norm,bucket2=excluded.bucket2,
                           source=excluded.source,source_time=excluded.source_time,last_seen=excluded.last_seen""",
                      (row['url'], title, norm, norm[:2], source, float(row['source_time'] or 0), seen, seen))
        c.execute('DELETE FROM topic_history WHERE source_time<?', (cutoff,))
        c.execute('DELETE FROM topic_dedupe_log WHERE created_at<?', (now_ms - TOPIC_AUDIT_RETENTION_MS,))

    def _topic_log(self, c, action, item, ts, match, reason, score, age_hours, details=None):
        now_ms = time.time() * 1000.0
        title = str(item.get('title') or '')
        source = str(item.get('source') or '')
        details_text = json.dumps(details or {}, ensure_ascii=False, separators=(',',':'))
        c.execute("""INSERT INTO topic_dedupe_log(
                     created_at,action,candidate_url,candidate_title,candidate_source,candidate_time,
                     matched_url,matched_title,matched_source,matched_time,reason,score,age_hours,details)
                     VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)""",
                  (now_ms, action, str(item.get('link') or ''), title, source, float(ts or 0),
                   str(match['url']), str(match['title']), str(match['source'] or ''), float(match['source_time'] or 0),
                   str(reason), float(score or 0), float(age_hours or 0), details_text))
        payload = {
            'action': action, 'url': str(item.get('link') or ''), 'title': title[:180], 'source': source,
            'matched_url': str(match['url']), 'matched_title': str(match['title'])[:180],
            'matched_source': str(match['source'] or ''), 'reason': str(reason),
            'score': round(float(score or 0), 6), 'age_hours': round(float(age_hours or 0), 3)
        }
        if details:
            payload.update(details)
        print('TOPIC_DEDUPE '+json.dumps(payload, ensure_ascii=False, separators=(',',':')), flush=True)

    def _topic_existing_match(self, c, item, ts):
        title = str(item.get('title') or '')
        norm = _topic_normalize(title)
        if not norm or len(norm) < 2 or not ts:
            return None
        low = float(ts) - TOPIC_OBSERVE_WINDOW_MS
        high = float(ts) + TOPIC_OBSERVE_WINDOW_MS
        rows = c.execute("""SELECT url,title,norm,source,source_time FROM topic_history
                            WHERE bucket2=? AND source_time BETWEEN ? AND ? AND url<>?
                            ORDER BY ABS(source_time-?) ASC LIMIT 400""",
                         (norm[:2], low, high, str(item.get('link') or ''), float(ts))).fetchall()
        best_observe = None
        best_protected = None
        best_gate = None
        for row in rows:
            other = str(row['norm'] or '')
            age_ms = abs(float(ts) - float(row['source_time'] or 0))
            raw_match = _topic_match(norm, other, protect_important=False)
            safe_match = _topic_match(norm, other, protect_important=True)
            if raw_match and not safe_match:
                # Audit safety guard: important numeric values or explicit negation differ.
                conflict = _topic_important_conflict(norm, other)
                reason, details = conflict if conflict else ('important_semantic_conflict', {})
                protected = {'action':'protected','match':row,'reason':reason,
                             'score':float(raw_match.get('score') or 0),'age_ms':age_ms,'details':details}
                if best_protected is None:
                    best_protected = protected
                continue
            if not safe_match:
                # High fuzzy similarity that current gates intentionally leave alone.
                # Record only; do not widen the automatic suppression rule yet.
                if not _topic_important_conflict(norm, other):
                    diag = _topic_bigram_dice(_topic_fuzzy_form(norm), _topic_fuzzy_form(other))
                    if diag >= 0.86 and min(len(norm),len(other)) >= 8 and best_gate is None:
                        best_gate={'action':'observe_gate','match':row,'reason':'current_gate_blocked',
                                   'score':diag,'age_ms':age_ms,
                                   'details':{'first3_same':norm[:3]==other[:3],
                                              'length_ratio':round(min(len(norm),len(other))/float(max(len(norm),len(other)) or 1),6)}}
                continue
            data = {'match':row,'reason':safe_match['reason'],'score':float(safe_match.get('score') or 0),'age_ms':age_ms,'details':{}}
            if age_ms <= TOPIC_DUP_WINDOW_MS:
                data['action'] = 'compare_body'
                return data
            if best_observe is None:
                data['action'] = 'observe_window'
                best_observe = data

        # The production rule deliberately buckets by the first two normalized characters.
        # Audit a small number of nearby rows outside that bucket too, but never suppress them.
        if best_gate is None:
            outside = c.execute("""SELECT url,title,norm,source,source_time FROM topic_history
                                   WHERE bucket2<>? AND source_time BETWEEN ? AND ? AND url<>?
                                   ORDER BY ABS(source_time-?) ASC LIMIT 200""",
                                (norm[:2], low, high, str(item.get('link') or ''), float(ts))).fetchall()
            for row in outside:
                other=str(row['norm'] or '')
                if _topic_important_conflict(norm,other) or min(len(norm),len(other))<8:
                    continue
                diag=_topic_bigram_dice(_topic_fuzzy_form(norm),_topic_fuzzy_form(other))
                if diag>=0.86:
                    age_ms=abs(float(ts)-float(row['source_time'] or 0))
                    best_gate={'action':'observe_gate','match':row,'reason':'bucket_or_gate_blocked',
                               'score':diag,'age_ms':age_ms,
                               'details':{'first2_same':False,'first3_same':norm[:3]==other[:3],
                                          'length_ratio':round(min(len(norm),len(other))/float(max(len(norm),len(other)) or 1),6)}}
                    break
        return best_protected or best_observe or best_gate

    def _topic_upsert_history(self, c, url, item, ts):
        title = str(item.get('title') or '')
        norm = _topic_normalize(title)
        if not norm or not ts:
            return
        now_ms = time.time() * 1000.0
        c.execute("""INSERT INTO topic_history(url,title,norm,bucket2,source,source_time,first_seen,last_seen)
                     VALUES (?,?,?,?,?,?,?,?)
                     ON CONFLICT(url) DO UPDATE SET title=excluded.title,norm=excluded.norm,bucket2=excluded.bucket2,
                       source=excluded.source,source_time=excluded.source_time,last_seen=excluded.last_seen""",
                  (url, title, norm, norm[:2], str(item.get('source') or ''), float(ts), now_ms, now_ms))

    @staticmethod
    def _clamp_standby_target(value):
        try:
            n=int(value)
        except Exception:
            n=DEFAULT_STANDBY
        return min(STANDBY_CHOICES,key=lambda x:abs(x-n))

    def _standby_target(self, c):
        row=c.execute("SELECT value FROM status WHERE key='standby_target'").fetchone()
        try:return self._clamp_standby_target(json.loads(row['value'])) if row else DEFAULT_STANDBY
        except (ValueError, TypeError):return DEFAULT_STANDBY

    def standby_target(self):
        with self.connect() as c:
            return self._standby_target(c)

    def set_standby_target(self, value, *, persist=None):
        n=self._clamp_standby_target(value)
        with self.connect() as c:
            if persist is not None:
                c.execute('PRAGMA busy_timeout=1500')
            c.execute('BEGIN IMMEDIATE')
            c.execute('INSERT OR REPLACE INTO status(key,value) VALUES (?,?)',('standby_target',json.dumps(n)))
            # Persist only after acquiring the writer. A rejected file write
            # rolls back SQLite and never starts retention on the new target.
            if persist is not None:
                persist(n)
        if persist is None:
            self.maintain_if_due(0)
        return n

    def standby_count(self):
        with self.connect() as c:
            return int(c.execute("""SELECT COUNT(*) FROM articles
              WHERE schema_version>=? AND body_file IS NOT NULL AND ready_time IS NOT NULL
                AND release_time<=0 AND state IN ('ready','retry','preparing')""",
                (VIEW_SCHEMA_MIN,)).fetchone()[0] or 0)

    def discover(self, items, authoritative=True):
        clean = {}
        for item in items:
            if not isinstance(item,dict):
                continue
            url = str(item.get('link') or '')
            if not re.match(r'^https?://', url) or _publisher_listing(url):
                continue
            # Input timestamps and public timestamps are milliseconds since Unix epoch.
            try:
                source_time = float(item.get('source_time') or item.get('timestamp') or 0)
            except (ValueError,TypeError,OverflowError):
                source_time = 0
            if not (0 <= source_time < float('inf')):
                source_time = 0
            clean[url] = (dict(item, source_time=source_time), source_time)
        discovery_limit=min(MAX_DISCOVERY,MAX_BODY_CACHE+MAX_NEW_BUFFER+self.standby_target())
        ordered = sorted(clean.items(), key=lambda x: x[1][1], reverse=True)[:MAX_DISCOVERY]
        with self.connect() as c:
            # A rejected publication must not keep occupying a place in the
            # candidate window. Prefer the next valid URL from this same poll.
            unavailable = set()
            if len(ordered) > discovery_limit:
                keys = [u for u, _ in ordered]
                placeholders = ','.join('?' for _ in keys)
                unavailable = {row['url'] for row in c.execute(
                    f'''SELECT url FROM articles WHERE url IN ({placeholders}) AND
                        (state='failed' OR (state IN ('evicted','retired') AND (error LIKE '本文重複:%' OR error='記事対象外:広告専用ページ')))''', keys)}
            latest = [pair for pair in ordered if pair[0] not in unavailable][:discovery_limit]
            initial = c.execute("SELECT value FROM status WHERE key='initial_urls'").fetchone()
            initial_urls = []
            if initial:
                try: initial_urls = list(json.loads(initial['value']))
                except Exception: initial_urls = []
            # The initial preparation target remains the committed 500-item cache.
            # v0.1.214 only expands the separate unconsumed new-item buffer to 500.
            if latest and (not initial_urls or len(initial_urls) != min(MAX_BODY_CACHE, len(latest))):
                initial_urls = [u for u, _ in latest[:MAX_BODY_CACHE]]
                c.execute('INSERT OR REPLACE INTO status VALUES (?,?)', ('initial_urls', json.dumps(initial_urls)))
                ready_now = {r['url'] for r in c.execute("SELECT url FROM articles WHERE state='ready' AND url IN (%s)" % ','.join('?'*len(initial_urls)), initial_urls)} if initial_urls else set()
                c.execute('INSERT OR REPLACE INTO status VALUES (?,?)', ('initial_completed', json.dumps(sorted(ready_now))))
            latest_urls=[u for u, _ in latest]
            known={}
            if latest_urls:
                placeholders=','.join('?' for _ in latest_urls)
                known={r['url']:(str(r['state'] or ''),str(r['error'] or '')) for r in
                       c.execute(f"SELECT url,state,error FROM articles WHERE url IN ({placeholders})",latest_urls)}
            topic_stats={'checked_new':0,'skipped':0,'protected':0,'observe_window':0,'observe_gate':0}
            for url, (item, ts) in latest:
                prior=known.get(url)
                # v0.1.215: only genuinely new URLs are compared against topic history.
                # Existing URLs must retain their ready/retry state and are never reclassified
                # merely because the worker restarted or a saved snapshot was loaded.
                decision=None
                if prior is None:
                    topic_stats['checked_new']+=1
                    decision=self._topic_existing_match(c,item,ts)
                    if decision:
                        age_hours=float(decision['age_ms'])/(60*60*1000.0)
                        self._topic_log(c,decision['action'],dict(item,link=url),ts,decision['match'],
                                        decision['reason'],decision['score'],age_hours,decision.get('details'))
                        topic_stats[decision['action']]=topic_stats.get(decision['action'],0)+1
                elif prior[0]=='failed' and prior[1]=='一覧の掲載元を再照合待ち':
                    # An authoritative feed or listing can supply the source again.
                    c.execute("UPDATE articles SET state='retry',attempts=0,retry_at=0,error='優先再抽出: 一覧の再準備' WHERE url=?", (url,))
                elif prior[0]=='evicted' and prior[1].startswith('類似タイトル重複(48h):'):
                    # Earlier versions skipped candidates on title alone.
                    c.execute("UPDATE articles SET state='pending',attempts=0,retry_at=0,error=NULL WHERE url=? AND body_file IS NULL", (url,))

                # A temporary latest-window eviction must be reversible.  Previously an item
                # that disappeared during a partial discovery stayed evicted forever even after
                # the same URL came back.  Site-policy evictions are still re-applied immediately
                # by filter_unpublished_sources().
                c.execute('''INSERT INTO articles(url,item,source_time) VALUES (?,?,?)
                  ON CONFLICT(url) DO UPDATE SET
                    item=excluded.item,source_time=excluded.source_time,
                    state=CASE WHEN articles.state='evicted' AND articles.error IN ('最新300件の対象外','最新500件の対象外','最新待機枠の対象外') THEN 'pending' ELSE articles.state END,
                    retry_at=CASE WHEN articles.state='evicted' AND articles.error IN ('最新300件の対象外','最新500件の対象外','最新待機枠の対象外') THEN 0 ELSE articles.retry_at END,
                    error=CASE WHEN articles.state='evicted' AND articles.error IN ('最新300件の対象外','最新500件の対象外','最新待機枠の対象外') THEN NULL ELSE articles.error END
                  WHERE articles.item IS NOT excluded.item OR articles.source_time IS NOT excluded.source_time
                     OR (articles.state='evicted' AND articles.error IN ('最新300件の対象外','最新500件の対象外','最新待機枠の対象外'))
                ''', (url, json.dumps(item, ensure_ascii=False), ts))
            now_ms=time.time()*1000.0
            c.execute('DELETE FROM topic_history WHERE source_time<?',(now_ms-TOPIC_OBSERVE_WINDOW_MS,))
            c.execute('DELETE FROM topic_dedupe_log WHERE created_at<?',(now_ms-TOPIC_AUDIT_RETENTION_MS,))
            topic_stats['history_rows']=int(c.execute('SELECT COUNT(*) n FROM topic_history').fetchone()['n'])
            topic_stats['log_rows']=int(c.execute('SELECT COUNT(*) n FROM topic_dedupe_log').fetchone()['n'])
            c.execute('INSERT OR REPLACE INTO status VALUES (?,?)',('topic_dedupe_last',json.dumps(topic_stats,ensure_ascii=False)))
            active_urls=[u for u, _ in latest]+list(unavailable)
            # Missing URLs are only evidence of eviction when every configured discovery source
            # completed.  A partial antenna/RSS outage must not permanently discard candidates.
            if authoritative and active_urls:
                placeholders=','.join('?' for _ in active_urls)
                # A rotation only visits two of the publisher lists. Absence
                # from the next RSS cycle is expected for list-only stories.
                # Expire unprepared list candidates with the seven-day index.
                c.execute(f"UPDATE articles SET state='evicted',error='最新待機枠の対象外' "
                          f"WHERE state IN ('pending','retry','failed') "
                          "AND NOT (source_time>=? AND CASE WHEN json_valid(item) THEN COALESCE(json_extract(item,'$.listing'),0) ELSE 0 END=1) "
                          f"AND (body_file IS NULL OR ready_time IS NULL) AND NOT (ready_time IS NOT NULL AND release_time>0 AND (view_until>strftime('%s','now') OR url IN (SELECT url FROM article_owners))) AND url NOT IN ({placeholders})", [now_ms-7*86400000, *active_urls])
                c.execute("DELETE FROM asset_claims WHERE EXISTS (SELECT 1 FROM articles a WHERE a.url=asset_claims.article AND a.state='evicted')")
        self.set_status('last_discovery', int(time.time()*1000))
        return len(latest)

    def filter_unpublished_sources(self, allowed):
        allowed = set(str(x) for x in (allowed or []) if x)
        if not allowed:
            return 0
        changed = 0
        with self.connect() as c:
            rows = c.execute("SELECT url,item,state FROM articles WHERE state IN ('pending','retry','failed','ready')").fetchall()
            for row in rows:
                try:
                    source=str(self._published_item(row).get('source') or '')
                except (ValueError,TypeError):
                    # Only the corrupted row needs a write snapshot. Re-read
                    # before restoring it so discovery cannot be rolled back.
                    if not c.in_transaction:c.execute('BEGIN IMMEDIATE')
                    row=c.execute("SELECT * FROM articles WHERE url=? AND state IN ('pending','retry','failed','ready')",
                                  (row['url'],)).fetchone()
                    if not row or row['error']=='一覧の掲載元を再照合待ち':continue
                    try:item=self._published_item(row)
                    except (ValueError,TypeError):item=self._restore_publisher(c,row)
                    if item is None:continue
                    source=str(item.get('source') or '')
                if source in allowed:
                    continue
                if row['state'] == 'ready':
                    c.execute("UPDATE articles SET state='retired',view_until=0,error='許可サイト外のため公開終了' WHERE url=?", (row['url'],))
                else:
                    c.execute("UPDATE articles SET state='evicted',error='許可サイト外のため候補除外' WHERE url=?", (row['url'],))
                changed += 1
            c.execute("DELETE FROM asset_claims WHERE EXISTS (SELECT 1 FROM articles a WHERE a.url=asset_claims.article AND a.state='evicted')")
            # Disabled-source topics must not suppress articles from still-enabled sources.
            c.execute("DELETE FROM topic_history WHERE url IN (SELECT url FROM articles INDEXED BY disabled_topic_urls WHERE state IN ('evicted','retired') AND substr(error,1,6)='許可サイト外')")
        return changed

    @staticmethod
    def _published_item(row):
        item=json.loads(row['item'])
        if not isinstance(item,dict) or item.get('link',row['url'])!=row['url']:
            raise ValueError('invalid published metadata')
        item['link']=row['url']
        return item

    def _restore_publisher(self,c,row):
        origin=c.execute("SELECT title,source FROM topic_history WHERE url=? AND source!=''",
                         (row['url'],)).fetchone()
        if not origin:
            self._remember_vacancy(c,row)
            self._forget_story(c,row['url'])
            c.execute("UPDATE articles SET state='failed',schema_version=0,error='一覧の掲載元を再照合待ち' WHERE url=?",
                      (row['url'],))
            return None
        item=dict(link=row['url'],source=origin['source'],title=origin['title'],timestamp=row['source_time'])
        c.execute("UPDATE articles SET item=? WHERE url=?",
                  (json.dumps(item,ensure_ascii=False),row['url']))
        return item

    def next_job(self):
        with self.connect() as c:
            c.execute('BEGIN IMMEDIATE')
            while True:
                row = c.execute("""SELECT * FROM articles
                  WHERE state IN ('pending','retry') AND retry_at<=?
                  ORDER BY CASE
                    WHEN state='retry' AND error='表示品質チェックによる優先再抽出' THEN 0
                    WHEN state='retry' AND error LIKE '優先再抽出:%' THEN 1
                    WHEN state='pending' THEN 2
                    ELSE 3 END,
                    attempts ASC, source_time DESC LIMIT 1""", (time.time(),)).fetchone()
                if not row:
                    return None
                # Never leave a worker reservation behind on malformed JSON.
                # Recover only the same registered source at this exact URL.
                try:
                    item=self._published_item(row)
                except (ValueError,TypeError):
                    item=self._restore_publisher(c,row)
                    if item is None:continue
                # Compare contents only after a complete snapshot exists.
                c.execute("UPDATE articles SET state='preparing',attempts=attempts+1 WHERE url=?", (row['url'],))
                break
        # v0.1.102: Preserve queue provenance for structured retry/success logging.
        # These private keys are ignored by the article extractor.
        item['_queue_state']=str(row['state'] or '')
        item['_attempt_number']=int(row['attempts'] or 0)+1
        # v0.1.97: Alfalfalfa/GOSSIPの再準備は、古いraw HTMLを再利用すると公開後に増えた
        # コメントが永久に反映されない。retry時だけ記事HTMLをoriginから取り直す。
        if row['state']=='retry' and (
            re.search(r'表示品質|分割記事|レスの欠落|未完了|本文抽出|画像を取得|読者コメント|記事品質|再準備', str(row['error'] or ''))
            or re.search(r'://(?:www\.)?(?:alfalfalfa\.com|gossip1\.net)/', str(item.get('link') or ''), re.I)
            or re.search(r'://news23vip\.livedoor\.blog/', str(item.get('link') or ''), re.I)
            or re.search(r'://blog\.livedoor\.jp/news23vip/', str(item.get('link') or ''), re.I)
            or re.search(r'://(?:blog\.)?esuteru\.com/', str(item.get('link') or ''), re.I)
        ):
            item['_force_article_refresh']=True
        return item

    def recover(self):
        with self.connect() as c:
            c.execute("UPDATE articles SET state='retry',retry_at=0,error='処理中の再起動から再開' WHERE state='preparing'")

    def migrate_retry_policy(self, version=2):
        """Apply retry-policy migrations once without deleting ready cache.

        v2 makes single remote media failures non-fatal, so old retries created by the
        stricter policy are worth retrying promptly.  Stagger them to avoid a Chromium
        burst immediately after upgrade.
        """
        key='retry_policy_version'
        now=time.time()
        with self.connect() as c:
            row=c.execute('SELECT value FROM status WHERE key=?',(key,)).fetchone()
            try: current=int(json.loads(row['value'])) if row else 0
            except Exception: current=0
            if current>=version:return 0
            rows=c.execute("SELECT url FROM articles WHERE state='retry' ORDER BY source_time DESC").fetchall()
            for i,row in enumerate(rows):
                c.execute("UPDATE articles SET retry_at=?,attempts=MIN(attempts,2) WHERE url=?",(now+min(i*3,300),row['url']))
            c.execute('INSERT OR REPLACE INTO status VALUES (?,?)',(key,json.dumps(version)))
            return len(rows)

    def migrate_extraction_policy(self, version=177):
        """Rebuild current articles whose site-specific extraction changed through v0.1.78.

        Existing completed snapshots stay readable while state is retry/preparing, so this
        migration is invisible to readers.  Jobs are staggered to avoid a startup burst.
        """
        key='extraction_policy_version'
        now=time.time()
        with self.connect() as c:
            row=c.execute('SELECT value FROM status WHERE key=?',(key,)).fetchone()
            try: current=int(json.loads(row['value'])) if row else 0
            except Exception: current=0
            if current>=version:return 0
            rows=c.execute("""SELECT url FROM articles
              WHERE state='ready' AND body_file IS NOT NULL AND ready_time IS NOT NULL
                AND (url LIKE '%://konoyubitomare.jp/%'
                  OR url LIKE '%://www.konoyubitomare.jp/%'
                  OR url LIKE '%://world-fusigi.net/%'
                  OR url LIKE '%://www.world-fusigi.net/%'
                  OR url LIKE '%://usi32.com/%'
                  OR url LIKE '%://www.usi32.com/%'
                  OR url LIKE '%://news23vip.livedoor.blog/%'
                  OR url LIKE '%://itainews.com/%'
                  OR url LIKE '%://www.itainews.com/%'
                  OR url LIKE '%://blog.esuteru.com/%')
              ORDER BY ready_time DESC""").fetchall()
            for i,row in enumerate(rows):
                c.execute("""UPDATE articles SET state='retry',retry_at=?,attempts=0,
                  error='v0.1.78 本文・X埋め込みルールで裏更新中' WHERE url=?""",
                  (now+2+i*2,row['url']))
            c.execute('INSERT OR REPLACE INTO status VALUES (?,?)',(key,json.dumps(version)))
            return len(rows)

    def migrate_direct_video_policy(self, version=183):
        """Rebuild ready itaishinja snapshots after preserving naked MP4/video.twimg links."""
        key='direct_video_policy_version'
        now=time.time()
        with self.connect() as c:
            row=c.execute('SELECT value FROM status WHERE key=?',(key,)).fetchone()
            try: current=int(json.loads(row['value'])) if row else 0
            except Exception: current=0
            if current>=version:return 0
            rows=c.execute("""SELECT url FROM articles
              WHERE state='ready' AND body_file IS NOT NULL AND ready_time IS NOT NULL
                AND (url LIKE '%://itaishinja.com/%' OR url LIKE '%://www.itaishinja.com/%')
              ORDER BY ready_time DESC""").fetchall()
            for i,row in enumerate(rows):
                c.execute("""UPDATE articles SET state='retry',retry_at=?,attempts=0,
                  error='v0.1.83 動画直リンク保護ルールで裏更新中' WHERE url=?""",
                  (now+2+i*2,row['url']))
            c.execute('INSERT OR REPLACE INTO status VALUES (?,?)',(key,json.dumps(version)))
            return len(rows)

    def migrate_navigation_cleanup_policy(self, version=184):
        """Rebuild providers whose article tail/navigation blocks were previously mixed into body."""
        key='navigation_cleanup_policy_version'
        now=time.time()
        with self.connect() as c:
            row=c.execute('SELECT value FROM status WHERE key=?',(key,)).fetchone()
            try: current=int(json.loads(row['value'])) if row else 0
            except Exception: current=0
            if current>=version:return 0
            rows=c.execute("""SELECT url FROM articles
              WHERE state='ready' AND body_file IS NOT NULL AND ready_time IS NOT NULL
                AND (url LIKE '%://goldennews.blog.jp/%'
                  OR url LIKE '%://blog.livedoor.jp/goldennews/%'
                  OR url LIKE '%://vippers.jp/%'
                  OR url LIKE '%://www.vippers.jp/%'
                  OR url LIKE '%://alfalfalfa.com/%'
                  OR url LIKE '%://www.alfalfalfa.com/%')
              ORDER BY ready_time DESC""").fetchall()
            for i,row in enumerate(rows):
                c.execute("""UPDATE articles SET state='retry',retry_at=?,attempts=0,
                  error='v0.1.88 記事内おすすめ・関連記事除去ルールで裏更新中' WHERE url=?""",
                  (now+2+i*2,row['url']))
            c.execute('INSERT OR REPLACE INTO status VALUES (?,?)',(key,json.dumps(version)))
            return len(rows)

    def migrate_queue_policy(self, version=189):
        """Bound retry backlog and retire stale migration retries without losing ready snapshots."""
        key='queue_policy_version'
        with self.connect() as c:
            row=c.execute('SELECT value FROM status WHERE key=?',(key,)).fetchone()
            try: current=int(json.loads(row['value'])) if row else 0
            except Exception: current=0
            if current>=version:return {'stale_ready':0,'stopped_ready':0,'stopped_failed':0}
            stale_ready=c.execute("""UPDATE articles SET state='ready',retry_at=0,
              error='旧バージョンの再準備待ちを整理・旧完成版を継続表示'
              WHERE state='retry' AND body_file IS NOT NULL AND ready_time IS NOT NULL
                AND error LIKE 'v0.1.%裏更新中'""").rowcount
            stopped_ready=c.execute("""UPDATE articles SET state='ready',retry_at=0,
              error='再準備を5回失敗したため旧完成版を継続表示'
              WHERE state='retry' AND body_file IS NOT NULL AND ready_time IS NOT NULL
                AND attempts>=? AND NOT (error='表示品質チェックによる優先再抽出' OR error LIKE '優先再抽出:%')""",
              (MAX_RETRY_ATTEMPTS,)).rowcount
            stopped_failed=c.execute("""UPDATE articles SET state='failed',retry_at=?,
              error=COALESCE(error,'') || ' / 5回失敗で自動停止'
              WHERE state='retry' AND (body_file IS NULL OR ready_time IS NULL)
                AND attempts>=? AND NOT (error='表示品質チェックによる優先再抽出' OR error LIKE '優先再抽出:%')""",
              (time.time(),MAX_RETRY_ATTEMPTS,)).rowcount
            c.execute('INSERT OR REPLACE INTO status VALUES (?,?)',(key,json.dumps(version)))
            return {'stale_ready':stale_ready,'stopped_ready':stopped_ready,'stopped_failed':stopped_failed}

    def migrate_site_profile_policy(self, version=208):
        """Priority-rebuild only providers whose dedicated profile changed.

        v0.1.90 introduced several provider profiles. v0.1.91 changed only GOSSIP/ラビット.
        v0.1.93 changed JIN/comment/media handling. v0.1.94 additionally fixes VIPPERな俺 and Alfalfalfa reader comments.
        v0.1.97 rebuilt Alfalfalfa/GOSSIP with reply-only body extraction and fresh reader comments. v0.1.98 fixes the migration trigger and GOSSIP full-reply range selection. v0.1.103 rebuilds Alfalfalfa/GOSSIP comments with semantic-only cards and complete comment dedupe rules. v0.1.104 adds VIPPERな俺 comment extraction and unified reader text sizing. v0.1.107 strictly scoped Alfalfalfa comments to the real Livedoor comment container. v0.1.111 switches Alfalfalfa to heading-bounded semantic comment extraction and fixes the migration trigger. v0.1.110 adds GOSSIP heading-bounded comment extraction for 「この記事へのコメント」. v0.1.111 forces Alfalfalfa rebuild after the corrected comment parser and preserves Fesoku replies below the visible Comment heading.
        """
        key='site_profile_policy_version'
        now=time.time()
        with self.connect() as c:
            row=c.execute('SELECT value FROM status WHERE key=?',(key,)).fetchone()
            try: current=int(json.loads(row['value'])) if row else 0
            except Exception: current=0
            if current>=version:return 0
            if version>=213 and current<213:
                where="""(url LIKE '%://gossip1.net/%' OR url LIKE '%://www.gossip1.net/%')"""
                label='優先再抽出:v0.1.114 GOSSIP本文末尾保持'
            elif current>=207:
                where="""(url LIKE '%://alfalfalfa.com/%'
                  OR url LIKE '%://www.alfalfalfa.com/%'
                  OR url LIKE '%://fesoku.net/%'
                  OR url LIKE '%://www.fesoku.net/%')"""
                label='優先再抽出:v0.1.111 アルファ再抽出強制/Fesoku Commentレス保持'
            elif current>=206:
                where="""(url LIKE '%://gossip1.net/%'
                  OR url LIKE '%://www.gossip1.net/%')"""
                label='優先再抽出:v0.1.110 GOSSIPコメント見出し対応'
            elif current>=204:
                where="""(url LIKE '%://alfalfalfa.com/%'
                  OR url LIKE '%://www.alfalfalfa.com/%')"""
                label='優先再抽出:v0.1.111 アルファ実コメント復元/関連記事除外'
            elif current>=203:
                where="""(url LIKE '%://news23vip.livedoor.blog/%'
                  OR url LIKE '%://blog.livedoor.jp/news23vip/%')"""
                label='優先再抽出:v0.1.104 VIPPERな俺コメント追加/文字サイズ統一'
            elif current>=196:
                where="""(url LIKE '%://alfalfalfa.com/%'
                  OR url LIKE '%://www.alfalfalfa.com/%'
                  OR url LIKE '%://gossip1.net/%'
                  OR url LIKE '%://www.gossip1.net/%')"""
                label='優先再抽出:v0.1.103 アルファ・GOSSIPコメント再構築/メタ情報修正'
            elif current>=194:
                where="""(url LIKE '%://alfalfalfa.com/%'
                  OR url LIKE '%://www.alfalfalfa.com/%'
                  OR url LIKE '%://gossip1.net/%'
                  OR url LIKE '%://www.gossip1.net/%')"""
                label='優先再抽出:v0.1.96 アルファ・GOSSIP本文/コメント更新'
            elif current>=192:
                where="""(url LIKE '%://jin115.com/%'
                  OR url LIKE '%://www.jin115.com/%'
                  OR url LIKE '%://news23vip.livedoor.blog/%'
                  OR url LIKE '%://blog.livedoor.jp/news23vip/%'
                  OR url LIKE '%://alfalfalfa.com/%'
                  OR url LIKE '%://www.alfalfalfa.com/%'
                  OR url LIKE '%://blog.esuteru.com/%'
                  OR url LIKE '%://esuteru.com/%'
                  OR url LIKE '%://hamusoku.com/%'
                  OR url LIKE '%://www.hamusoku.com/%'
                  OR url LIKE '%://gossip1.net/%'
                  OR url LIKE '%://www.gossip1.net/%'
                  OR url LIKE '%://kinisoku.com/%'
                  OR url LIKE '%://www.kinisoku.com/%'
                  OR url LIKE '%://blog.livedoor.jp/kinisoku/%')"""
                label='優先再抽出:v0.1.94 JIN・VIPPER・アルファ・はちま・ハム速・GOSSIP・キニ速'
            elif current>=191:
                where="""(url LIKE '%://jin115.com/%'
                  OR url LIKE '%://www.jin115.com/%'
                  OR url LIKE '%://kinisoku.com/%'
                  OR url LIKE '%://www.kinisoku.com/%'
                  OR url LIKE '%://blog.livedoor.jp/kinisoku/%'
                  OR url LIKE '%://news23vip.livedoor.blog/%'
                  OR url LIKE '%://blog.livedoor.jp/news23vip/%'
                  OR url LIKE '%://alfalfalfa.com/%'
                  OR url LIKE '%://www.alfalfalfa.com/%')"""
                label='優先再抽出:v0.1.94 JIN・キニ速・VIPPER・アルファ'
            elif current>=190:
                where="""(url LIKE '%://gossip1.net/%'
                  OR url LIKE '%://www.gossip1.net/%'
                  OR url LIKE '%://rabitsokuhou.2chblog.jp/%'
                  OR url LIKE '%://news23vip.livedoor.blog/%'
                  OR url LIKE '%://blog.livedoor.jp/news23vip/%'
                  OR url LIKE '%://alfalfalfa.com/%'
                  OR url LIKE '%://www.alfalfalfa.com/%')"""
                label='優先再抽出:v0.1.94 GOSSIP・ラビット・VIPPER・アルファ'
            else:
                where="""(url LIKE '%://gossip1.net/%'
                  OR url LIKE '%://www.gossip1.net/%'
                  OR url LIKE '%://negisoku.com/%'
                  OR url LIKE '%://www.negisoku.com/%'
                  OR url LIKE '%://blog.esuteru.com/%'
                  OR url LIKE '%://esuteru.com/%'
                  OR url LIKE '%://fesoku.net/%'
                  OR url LIKE '%://www.fesoku.net/%'
                  OR url LIKE '%://nanjpride.blog.jp/%'
                  OR url LIKE '%://rock1963roll.livedoor.blog/%'
                  OR url LIKE '%://blog.livedoor.jp/rock1963roll/%'
                  OR url LIKE '%://crx7601.com/%'
                  OR url LIKE '%://www.crx7601.com/%'
                  OR url LIKE '%://kinisoku.com/%'
                  OR url LIKE '%://www.kinisoku.com/%'
                  OR url LIKE '%://blog.livedoor.jp/kinisoku/%'
                  OR url LIKE '%://rabitsokuhou.2chblog.jp/%'
                  OR url LIKE '%://news23vip.livedoor.blog/%'
                  OR url LIKE '%://blog.livedoor.jp/news23vip/%'
                  OR url LIKE '%://alfalfalfa.com/%'
                  OR url LIKE '%://www.alfalfalfa.com/%')"""
                label='優先再抽出:v0.1.94 サイト別本文プロファイル'
            rows=c.execute(f"""SELECT url FROM articles
              WHERE state='ready' AND body_file IS NOT NULL AND ready_time IS NOT NULL
                AND {where}
              ORDER BY ready_time DESC""").fetchall()
            for i,row in enumerate(rows):
                c.execute("""UPDATE articles SET state='retry',retry_at=?,attempts=0,
                  error=? WHERE url=?""",(now+1+i*0.35,label,row['url']))
            c.execute('INSERT OR REPLACE INTO status VALUES (?,?)',(key,json.dumps(version)))
            return len(rows)


    def migrate_failure_resilience_policy(self, version=199):
        """Retry old hard-failed articles once after v0.1.99 media/fallback fixes.

        Successful ready rows also start clean so historical preparation starts do not
        count as future failures.  Failed rows are staggered to avoid a retry storm.
        """
        key='failure_resilience_policy_version'
        now=time.time()
        with self.connect() as c:
            row=c.execute('SELECT value FROM status WHERE key=?',(key,)).fetchone()
            try: current=int(json.loads(row['value'])) if row else 0
            except Exception: current=0
            if current>=version:return {'requeued':0,'ready_reset':0}
            ready_reset=c.execute("UPDATE articles SET attempts=0 WHERE state='ready' AND attempts<>0").rowcount
            rows=c.execute("SELECT url FROM articles WHERE state='failed' ORDER BY retry_at ASC,url ASC").fetchall()
            for i,row in enumerate(rows):
                c.execute("UPDATE articles SET state='retry',attempts=0,retry_at=?,error='v0.1.99 失敗耐性修正後の再準備' WHERE url=?",
                          (now+5+i*5,row['url']))
            c.execute('INSERT OR REPLACE INTO status VALUES (?,?)',(key,json.dumps(version)))
            return {'requeued':len(rows),'ready_reset':ready_reset}

    def migrate_v0113_targeted_policy(self, version=213):
        """Requeue only hard failures fixed by v0.1.114."""
        key='v0113_targeted_policy_version'
        now=time.time()
        media_terms=('重要画像を取得できません','重要画像が本文整形中に失われました','X投稿を取得できません')
        exact_urls=('https://itsoku.org/archives/63504737.html','https://rabitsokuhou.2chblog.jp/archives/69037000.html')
        with self.connect() as c:
            row=c.execute('SELECT value FROM status WHERE key=?',(key,)).fetchone()
            try: current=int(json.loads(row['value'])) if row else 0
            except Exception: current=0
            if current>=version:return {'requeued':0}
            rows=c.execute("SELECT url,error FROM articles WHERE state='failed' ORDER BY retry_at ASC,url ASC").fetchall()
            targets=[]
            for row in rows:
                err=str(row['error'] or '')
                if row['url'] in exact_urls or any(term in err for term in media_terms):targets.append(row['url'])
            for i,url in enumerate(targets):
                c.execute("UPDATE articles SET state='retry',attempts=0,retry_at=?,error='v0.1.114 対象限定再試行' WHERE url=?",(now+1+i*0.35,url))
            c.execute('INSERT OR REPLACE INTO status VALUES (?,?)',(key,json.dumps(version)))
            return {'requeued':len(targets)}

    def migrate_v0114_targeted_policy(self, version=214):
        """Requeue v0.1.114 site-specific fixes without rebuilding unrelated articles."""
        key='v0114_targeted_policy_version'
        now=time.time()
        exact_urls=(
            'https://itsoku.org/archives/63504737.html',
            'https://rabitsokuhou.2chblog.jp/archives/69037000.html',
            'https://rabitsokuhou.2chblog.jp/archives/69036693.html',
        )
        with self.connect() as c:
            row=c.execute('SELECT value FROM status WHERE key=?',(key,)).fetchone()
            try: current=int(json.loads(row['value'])) if row else 0
            except Exception: current=0
            if current>=version:return {'requeued':0}
            targets=[]
            for url in exact_urls:
                r=c.execute('SELECT url FROM articles WHERE url=?',(url,)).fetchone()
                if r: targets.append(url)
            # GOSSIPの既存ready/retryも新しいent_res固定抽出へ更新。
            rows=c.execute("SELECT url FROM articles WHERE url LIKE '%://gossip1.net/%' OR url LIKE '%://www.gossip1.net/%'").fetchall()
            for r in rows:
                if r['url'] not in targets: targets.append(r['url'])
            for i,url in enumerate(targets):
                c.execute("UPDATE articles SET state='retry',attempts=0,retry_at=?,error='v0.1.114 サイト専用再抽出' WHERE url=?",(now+1+i*0.20,url))
            c.execute('INSERT OR REPLACE INTO status VALUES (?,?)',(key,json.dumps(version)))
            return {'requeued':len(targets)}

    def migrate_v0115_targeted_policy(self, version=215):
        """Rebuild only providers changed by v0.1.116: GOSSIP full ent_res and Esuteru real comments."""
        key='v0115_targeted_policy_version'
        now=time.time()
        with self.connect() as c:
            row=c.execute('SELECT value FROM status WHERE key=?',(key,)).fetchone()
            try: current=int(json.loads(row['value'])) if row else 0
            except Exception: current=0
            if current>=version:return {'requeued':0}
            rows=c.execute("""SELECT url FROM articles
              WHERE url LIKE '%://gossip1.net/%' OR url LIKE '%://www.gossip1.net/%'
                 OR url LIKE '%://blog.esuteru.com/%' OR url LIKE '%://esuteru.com/%'
              ORDER BY url ASC""").fetchall()
            targets=[];seen=set()
            for r in rows:
                u=r['url']
                if u in seen:continue
                seen.add(u);targets.append(u)
            for i,url in enumerate(targets):
                c.execute("UPDATE articles SET state='retry',attempts=0,retry_at=?,error='v0.1.116 GOSSIP全レス/はちま実コメント再抽出' WHERE url=?",(now+1+i*0.15,url))
            c.execute('INSERT OR REPLACE INTO status VALUES (?,?)',(key,json.dumps(version)))
            return {'requeued':len(targets)}

    def migrate_failed_visibility_policy(self, version=190):
        """Start a 24h visibility window for pre-v0.1.90 auto-stopped history."""
        key='failed_visibility_policy_version'
        now=time.time()
        with self.connect() as c:
            row=c.execute('SELECT value FROM status WHERE key=?',(key,)).fetchone()
            try: current=int(json.loads(row['value'])) if row else 0
            except Exception: current=0
            if current>=version:return 0
            changed=c.execute("UPDATE articles SET retry_at=? WHERE state='failed' AND retry_at<=0",(now,)).rowcount
            c.execute('INSERT OR REPLACE INTO status VALUES (?,?)',(key,json.dumps(version)))
            return changed

    def defer_selenium(self, job):
        # Capacity deferral is not an extraction failure. Restore the exact
        # claim only if it is still ours. retry_at and prior errors are intact.
        previous=job['_queue_state']
        if previous not in ('pending','retry'):
            raise ValueError('invalid deferred state')
        with self.connect() as c:
            c.execute("UPDATE articles SET state=?,attempts=attempts-1 WHERE url=? AND state='preparing' AND attempts=? AND attempts>0",
                      (previous,job['link'],job['_attempt_number']))

    def exclude_offer(self, job):
        """Only the claimed product catalogue page, never a title-only match."""
        url = job.get('link')
        if not re.fullmatch(r'(?:honwaka2ch\.livedoor\.biz|itsoku\.org|jin115\.com)/archives/\d+\.html', _story_address(url)):
            return False
        with self.connect() as c:
            c.execute('BEGIN IMMEDIATE')
            old=c.execute("""SELECT * FROM articles WHERE url=? AND state='preparing'
                             AND attempts=?""",(url,job.get('_attempt_number'))).fetchone()
            if not old:
                return False
            self._remember_vacancy(c,old)
            self._forget_story(c,url)
            # Keep files and current reader leases. Discovery can immediately
            # fill this slot with the next legitimate candidate.
            c.execute("""UPDATE articles SET state='retired',error='記事対象外:広告専用ページ',
                      view_until=MAX(view_until,?),retry_at=0 WHERE url=?""",(time.time()+600,url))
            c.execute('DELETE FROM asset_claims WHERE article=?',(url,))
            self._refill_duplicates(c)
            return True

    def fail(self, url, error, *, observed=None, observed_item=None):
        """Record a failed article preparation and return structured retry metadata.

        v0.1.102 keeps the durable retry policy unchanged, but returns enough detail for
        prepare_worker.py to emit one machine-readable journal line per failure.
        """
        with self.connect() as c:
            if observed is not None:
                # A new generation may have committed while the reader or
                # maintenance pass was examining the old one.
                c.execute('BEGIN IMMEDIATE')
            row = c.execute('SELECT url,attempts,body_file,ready_time,release_time,error,state,revision,schema_version,item FROM articles WHERE url=?', (url,)).fetchone()
            if observed is not None and (not row or row['state'] not in ('ready','retry','preparing') or
                    (row['body_file'],row['revision'])!=observed or row['schema_version']<VIEW_SCHEMA_MIN or
                    (observed_item is not None and row['item']!=observed_item)):
                return None
            if observed is not None:
                # A confirmed missing file is not an ordinary failed refresh.
                # Keep the last bytes/ownership and revision, but remove this
                # generation from all public counts immediately.
                self._remember_vacancy(c,row)
                self._forget_story(c,url)
                if row['state']!='ready':
                    # Invalidate the fallback without reissuing an in-flight
                    # preparation or resetting an existing retry budget.
                    c.execute("UPDATE articles SET schema_version=0,error=? WHERE url=?",
                              ('再準備: '+str(error)[:335],url))
                    return {'state':row['state'],'attempts':row['attempts'],'kept_old_ready':False}
                c.execute("""UPDATE articles SET state='retry', attempts=0, retry_at=0, schema_version=0,
                             error=? WHERE url=?""", ('優先再抽出: 再準備 '+str(error)[:335], url))
                return {'state':'retry','attempts':0,'retry_at':0,'delay_seconds':0,'kept_old_ready':False}
            attempts=int(row['attempts'] or 0) if row else 1
            priority=bool(row and ((row['error'] or '')=='表示品質チェックによる優先再抽出' or (row['error'] or '').startswith('優先再抽出:')))
            if attempts >= MAX_RETRY_ATTEMPTS and not priority:
                now=time.time()
                if row and row['body_file'] and row['ready_time'] and row['schema_version']>=VIEW_SCHEMA_MIN:
                    c.execute("UPDATE articles SET state='ready',retry_at=0,error=? WHERE url=?",
                              ('再準備を5回失敗したため旧完成版を継続表示: '+str(error)[:380], url))
                    return {'state':'ready','attempts':attempts,'retry_at':0,'delay_seconds':0,'kept_old_ready':True}
                c.execute("UPDATE articles SET state='failed',retry_at=?,error=? WHERE url=?",
                          (now,'5回失敗で自動停止: '+str(error)[:420], url))
                return {'state':'failed','attempts':attempts,'retry_at':now,'delay_seconds':0,'kept_old_ready':False}
            delay=min(RETRY_MAX_SECONDS, RETRY_BASE_SECONDS * 2**min(5,max(0,attempts-1)))
            retry_at=time.time()+delay
            c.execute("UPDATE articles SET state='retry',retry_at=?,error=? WHERE url=?", (retry_at, str(error)[:500], url))
            return {'state':'retry','attempts':attempts,'retry_at':retry_at,'delay_seconds':delay,'kept_old_ready':False}

    def asset_path(self, public):
        match = ASSET_RE.fullmatch(public or '')
        if not match:
            raise ValueError('invalid prepared asset path')
        return self.assets / match.group(1)

    @staticmethod
    def _source_key(source):
        # Inline images bypass the HTTP cache. Never put megabytes of base64
        # in a SQLite primary key or in the raw HTTP deletion queue.
        if source and source.startswith('data:'):
            return 'inline-sha256:'+hashlib.sha256(source.encode()).hexdigest()
        return source

    @staticmethod
    def _identity(st):
        return (st.st_dev, st.st_ino, st.st_size, st.st_mtime_ns, st.st_ctime_ns, st.st_nlink)

    @classmethod
    def _verified_asset(cls, path, inspect=None):
        # Only the preparer calls this. Never hash an entire GIF into memory.
        try:
            st=path.lstat()
            if not stat.S_ISREG(st.st_mode) or st.st_nlink!=1 or not st.st_size:
                return None
            digest=hashlib.sha256()
            identity = cls._identity(st)
            with path.open('rb') as source:
                if identity != cls._identity(os.fstat(source.fileno())):
                    return None
                for part in iter(lambda:source.read(128*1024),b''):
                    digest.update(part)
                if digest.hexdigest() != path.name.split('.',1)[0]:
                    return None
                if inspect is not None:
                    # Parse exactly the file just hashed, outside the SQLite transaction.
                    source.seek(0)
                    inspect(source, st.st_size)
            if identity == cls._identity(path.lstat()):
                return st
        except OSError:
            return None

    @staticmethod
    def asset_media_type(prefix, declared):
        """Use the actual raster type for already admitted image formats."""
        if declared not in ('image/jpeg','image/png','image/gif','image/webp'):
            return declared
        if prefix.startswith(b'\xff\xd8\xff'):
            return 'image/jpeg'  # Includes JPEG cameras with an MPO auxiliary image.
        if prefix.startswith(b'\x89PNG\r\n\x1a\n'):
            return 'image/png'
        if prefix.startswith((b'GIF87a',b'GIF89a')):
            return 'image/gif'
        if prefix[:4]==b'RIFF' and prefix[8:12]==b'WEBP':
            return 'image/webp'
        return declared

    def save_asset(self, data, mime, source='', article=''):
        source=self._source_key(source)
        types = {'image/jpeg':'jpg','image/png':'png','image/gif':'gif','image/webp':'webp',
                 'image/avif':'avif','image/svg+xml':'svg','image/bmp':'bmp'}
        mime = mime.split(';')[0].strip().lower()
        if mime not in types or not data:
            raise ValueError('unsupported/empty media: ' + mime)
        mime = self.asset_media_type(data[:12],mime)
        name = hashlib.sha256(data).hexdigest() + '.' + types[mime]
        public = '/prepared/assets/' + name
        path = self.asset_path(public)
        if not os.path.lexists(path):
            self.atomic(path, data)
        verified=self._verified_asset(path)
        with self.connect() as c:
            c.execute('BEGIN IMMEDIATE')
            # A collection pass can finish between the original write and
            # registration. Recheck under the same lock as the new claim.
            try:
                current=path.lstat()
            except FileNotFoundError:
                current=None
            if not current or not verified or self._identity(current)!=self._identity(verified):
                if current and (not stat.S_ISREG(current.st_mode) or current.st_nlink!=1):
                    raise ValueError('unexpected asset type')
                if current and not c.execute('SELECT 1 FROM asset_files WHERE path=?',(public,)).fetchone():
                    raise ValueError('unverified asset owner')
                self.atomic(path, data)
                if not self._verified_asset(path):
                    raise ValueError('asset readback mismatch')
            c.execute('INSERT OR REPLACE INTO asset_files VALUES (?,?)',(public,len(data)))
            if source:
                c.execute('INSERT OR REPLACE INTO asset_sources VALUES (?,?,?)', (source, public, mime))
            if article:
                c.execute('INSERT OR REPLACE INTO asset_claims(article,path,touched) VALUES (?,?,?)',
                          (article,public,time.time()))
        return {'path':public,'mime':mime,'bytes':len(data)}

    def known_asset(self, source, article='', *, inspect_image=None):
        """Optionally check the verified file and return its display dimensions.

        The inspector returns an empty dict for a valid image without a known
        size, or None for an unusable source mapping. Shared files stay intact.
        """
        source=self._source_key(source)
        with self.connect() as c:
            if article:
                c.execute('BEGIN IMMEDIATE')
            row = c.execute('SELECT * FROM asset_sources WHERE url=?', (source,)).fetchone()
            if row and article:
                touched = time.time()
                c.execute('INSERT OR REPLACE INTO asset_claims(article,path,touched) VALUES (?,?,?)',
                          (article,row['path'],touched))
        if row:
            path = self.asset_path(row['path'])
            info = {}
            def inspect(stream, length):
                nonlocal info
                info = inspect_image(stream, length, row['kind'])
            verified = self._verified_asset(path, inspect if inspect_image is not None else None)
            if verified and info is not None:
                return dict(info, path=row['path'], mime=row['kind'], bytes=verified.st_size)
            if article or (verified and info is None):
                with self.connect() as c:
                    # A later download may already own the URL or claim. Do not
                    # discard its newer entry when an older header check fails.
                    if verified and info is None:
                        c.execute('DELETE FROM asset_sources WHERE url=? AND path=? AND kind=?',
                                  (source,row['path'],row['kind']))
                    if article:
                        c.execute('DELETE FROM asset_claims WHERE article=? AND path=? AND touched=?',
                                  (article,row['path'],touched))

    def forget_asset_source(self, source):
        """Forget only the source->asset mapping. Never delete a shared asset here."""
        source=self._source_key(source)
        with self.connect() as c:
            c.execute('DELETE FROM asset_sources WHERE url=?',(source,))

    @staticmethod
    def _snapshot_revision(snapshot, assets):
        revision_seed = json.dumps({
            'title': snapshot.get('title') or '',
            'html': snapshot.get('html') or '',
            'assets': sorted(assets),
            'videos': snapshot.get('videos') or [],
            'site_feedback': snapshot.get('site_feedback') or []
        }, ensure_ascii=False, sort_keys=True, separators=(',',':')).encode('utf-8')
        return hashlib.sha256(revision_seed).hexdigest()[:20]

    @staticmethod
    def _body_names(url):
        # Both slots retain the legacy on-disk filename shape. A reader that
        # selected the previous generation must not see uncommitted bytes.
        key = url.encode('utf-8')
        return tuple(hashlib.sha256(prefix + key).hexdigest() + '.json'
                     for prefix in (b'', b'matome-rebuild\0'))

    def _body_stamp(self, name):
        if not re.fullmatch(r'[a-f0-9]{64}\.json', name):
            return None
        try:
            st = (self.bodies/name).lstat()
        except FileNotFoundError:
            return None
        if not stat.S_ISREG(st.st_mode) or st.st_nlink != 1:
            return None
        return f'{st.st_dev}:{st.st_ino}:{st.st_size}:{st.st_mtime_ns}'

    @contextmanager
    def _publication(self):
        staged = {}
        try:
            with self.connect() as c:
                c.execute('BEGIN IMMEDIATE')
                yield c, staged
        except Exception:
            # If COMMIT reported an error its outcome may be uncertain. Never
            # unlink the visible generation. Cleanup must not mask this error.
            if staged:
                try:
                    with self.connect() as c:
                        c.execute('BEGIN IMMEDIATE')
                        self._discard_replaced(c, staged)
                except (OSError, sqlite3.Error):
                    pass
            raise

    def _stage_body(self, c, staged, url, previous, data):
        names = self._body_names(url)
        name = names[1] if previous == names[0] else names[0]
        path = self.bodies/name
        initial_stamp = None
        if os.path.lexists(path):
            # The inactive slot can be a previous generation or a complete
            # file left by a killed writer. Do not overwrite unknown files.
            initial_stamp = self._body_stamp(name)
            if (not initial_stamp or
                    c.execute('SELECT 1 FROM articles WHERE body_file=? LIMIT 1', (name,)).fetchone()):
                raise ValueError('body file already in use')
            prior = json.loads(path.read_bytes())
            if not isinstance(prior, dict) or prior.get('url') != url:
                raise ValueError('body file owner mismatch')
        c.execute('DELETE FROM superseded_bodies WHERE name=?', (name,))
        if previous in names:
            stamp = self._body_stamp(previous)
            if stamp:
                c.execute('INSERT OR REPLACE INTO superseded_bodies VALUES (?,?,?)',
                          (previous, stamp, time.time()+120))
        try:
            self.atomic(path, data)
        except Exception:
            # May have failed immediately after rename.
            try:
                stamp = self._body_stamp(name)
                if stamp and stamp != initial_stamp and path.read_bytes() == data:
                    staged[name] = stamp
            except OSError:
                pass
            raise
        stamp = self._body_stamp(name)
        if not stamp:
            raise ValueError('body publication missing')
        staged[name] = stamp
        if path.read_bytes() != data:
            raise ValueError('body readback mismatch')
        return name

    def _discard_replaced(self, c, candidates):
        """Caller holds the SQLite writer lock. Verify ownership again after COMMIT."""
        if not candidates:
            return
        owned = set()
        names = tuple(candidates)
        for at in range(0, len(names), 400):
            part = names[at:at+400]
            query = 'SELECT body_file FROM articles WHERE body_file IN (%s)' % ','.join('?'*len(part))
            owned.update(row[0] for row in c.execute(query, part))
        for name, stamp in candidates.items():
            try:
                if name not in owned and stamp and self._body_stamp(name) == stamp:
                    (self.bodies/name).unlink(missing_ok=True)
            except OSError:
                c.execute('UPDATE superseded_bodies SET collect_after=? WHERE name=?',
                          (time.time()+60,name))
                continue
            c.execute('DELETE FROM superseded_bodies WHERE name=? AND stamp=?', (name, stamp))

    def reconcile_revision(self, url, expected):
        """Repair a stale DB index only for the exact, verified durable body."""
        with self.connect() as c:
            c.execute('PRAGMA busy_timeout=350')
            c.execute('BEGIN IMMEDIATE')
            row=c.execute("SELECT * FROM articles WHERE url=? AND state='ready' AND revision=?",
                          (url,expected)).fetchone()
            if not row or row['body_file'] not in self._body_names(url):
                return False
            name=row['body_file']
            if not self._body_stamp(name):
                return False
            path=self.bodies / name
            try:
                stamp=path.stat()
                body=json.loads(path.read_text(encoding='utf-8'))
                assets=set(body.get('assets') or [])
                if (body.get('url')!=url or body.get('title')!=row['title'] or
                    body.get('schema')!=SCHEMA or not body.get('complete') or not body.get('html') or
                    body.get('thumb') not in assets or body.get('revision')==expected or
                    self._snapshot_revision(body,assets)!=body.get('revision') or
                    any(not ASSET_RE.fullmatch(a) or self.asset_path(a).stat().st_size<=0 for a in assets) or
                    stamp!=path.stat()):
                    return False
            except (OSError,ValueError,TypeError,AttributeError):
                return False
            c.execute("UPDATE articles SET revision=?,assets=?,thumb=? WHERE url=? AND revision=?",
                      (body['revision'],json.dumps(sorted(assets)),body['thumb'],url,expected))
            return True

    @staticmethod
    def _forget_story(c, url):
        c.execute('DELETE FROM quality_review WHERE url=?', (url,))
        c.execute('DELETE FROM article_probes WHERE url=?', (url,))
        c.execute('DELETE FROM article_fingerprints WHERE url=?', (url,))

    @staticmethod
    def _remember_story(c, url, revision, profile):
        """This index has the same lifetime as the corresponding publication."""
        ReadyStore._forget_story(c, url)
        c.execute('INSERT INTO article_fingerprints VALUES (?,?,?)',
                  (url, revision, json.dumps(profile, ensure_ascii=False, separators=(',', ':'))))
        c.executemany('INSERT OR IGNORE INTO article_probes VALUES (?,?)',
                      [(token, url) for token in _story_tokens(profile)])

    def _matching_photos(self, url, profile, assets):
        """Bounded, local comparisons before acquiring the publication lock."""
        photos=profile['images']
        if (not photos or len(photos)>26 or profile['players'] or profile.get('ambiguous') or
                len(profile.get('times',()))<12 or len(profile.get('posted',()))<10):
            return set()
        # Nominate at most four potential matches through the citation,
        # time and asset indexes. Do not read files under a write lock.
        tokens=[]
        if profile['thread']:
            tokens.append('r'+profile['thread'])
        if len(photos)==1 or (len(profile['posted'])>=18 and len(profile['times'])>=18):
            tokens.extend('d'+t for t in profile['times'][:2])
            if len(photos)>1:
                tokens.extend('i'+t for t in photos[:2])
        if not tokens:
            return set()
        query=','.join('?' for _ in tokens)
        with self.connect() as c:
            rows=c.execute(f'''WITH candidates AS (
                  SELECT url,count(*) AS hits FROM article_probes
                  WHERE token IN ({query}) AND url<>? GROUP BY url)
                SELECT a.url,a.revision,a.assets,f.data FROM candidates k
                CROSS JOIN articles a ON a.url=k.url
                CROSS JOIN article_fingerprints f ON f.url=k.url AND f.revision=a.revision
                WHERE a.state='ready'
                ORDER BY k.hits DESC,a.ready_time DESC,k.url LIMIT 4''',
                [*tokens,url]).fetchall()
        if not rows:
            return set()
        found=set()
        paths={_story_hash(k):k for k in assets if isinstance(k,str)}
        memo={}
        remaining=16_000_000
        def preview(key):
            nonlocal remaining
            if key in memo:
                return memo[key]
            if key not in paths or len(memo)>=40:
                return None
            memo[key]=None
            try:
                from PIL import Image
            except ImportError:
                return None
            try:
                path=self.asset_path(paths[key])
                info=path.lstat()
                if (not stat.S_ISREG(info.st_mode) or info.st_nlink!=1 or
                        not 0<info.st_size<=min(remaining,3_000_000)):
                    return None
                remaining-=info.st_size
                content=path.read_bytes()
                if len(content)!=info.st_size or hashlib.sha256(content).hexdigest()!=path.stem:
                    return None
                with Image.open(io.BytesIO(content),formats=('JPEG','PNG','WEBP')) as original:
                    w,h=original.size
                    if min(w,h)<48 or w*h>24_000_000 or getattr(original,'is_animated',False):
                        return None
                    # A camera JPEG can have far more pixels than its
                    # republished thumbnail. Only compare a large baseline
                    # JPEG if the decoder can subsample before allocating
                    # pixels. Progressive scans and other formats keep the
                    # original limit. Never merge differently rotated views.
                    large=w*h>6_000_000
                    if large and (original.format!='JPEG' or original.info.get('progressive') or
                                  original.info.get('progression')):
                        return None
                    if original.info.get('exif') and original.getexif().get(274,1)!=1:
                        return None
                    original.draft('RGB',(96,96))
                    if large and original.width*original.height>500_000:
                        return None
                    # Downsample before converting to avoid a full-size copy.
                    thumb=original.resize((20,20), Image.Resampling.BILINEAR, reducing_gap=2.0).convert('RGB')
                    rgb=thumb.tobytes()
                    if any(hi-lo>=40 for lo,hi in thumb.getextrema()):
                        memo[key]=(w/h,rgb)
            except (OSError, Image.DecompressionBombError, SyntaxError, ValueError, AttributeError, KeyError, TypeError, OverflowError, EOFError):
                return None
            return memo[key]

        for row in rows:
            other=json.loads(row['data'])
            if not _photo_pair_possible(profile,other) or _story_match(profile,other):
                continue
            paths.update((_story_hash(k),k) for k in json.loads(row['assets'] or '[]') if isinstance(k,str))
            if _same_album(photos,other['images'],preview):
                found.add((row['url'],row['revision']))
        return found

    def _matching_stories(self, c, url, profile, photo_matches=()):
        tokens = list(_story_tokens(profile))
        placeholders = ','.join('?' for _ in tokens)
        # Count only matching tokens first. An unconstrained join picked
        # ready_order then probed every stored article for each new one.
        # Apply the cap *after* checking the published revision and eligibility.
        candidates = c.execute(f'''WITH candidates AS (
                SELECT url,count(*) AS hits FROM article_probes
                WHERE token IN ({placeholders}) AND url<>? GROUP BY url)
            SELECT a.url,a.item,a.source_time,a.ready_time,a.release_time,
                   a.title,a.state,a.revision,f.data,k.hits
            FROM candidates k
            CROSS JOIN articles a ON a.url=k.url
            CROSS JOIN article_fingerprints f ON f.url=k.url AND a.revision=f.revision
            WHERE a.state='ready' AND a.schema_version>=?
              AND a.body_file IS NOT NULL AND a.ready_time IS NOT NULL
            ORDER BY k.hits DESC,a.ready_time ASC,k.url LIMIT 32''',
                                   [*tokens, url, VIEW_SCHEMA_MIN]).fetchall()
        matches = []
        for row in candidates:
            other = json.loads(row['data'])
            reason = _story_match(profile, other)
            if not reason and (row['url'], row['revision']) in photo_matches:
                reason = 'photographic_replies'
            if reason:
                matches.append((row, other, reason))
        return matches

    def _retain_richest(self, c, source, profile, now, photo_matches=()):
        """Return the inherited position or None when a better copy already exists.
        Retirement keeps current readers' leases and asset ownership intact.
        """
        url = source['url']
        matches = self._matching_stories(c, url, profile, photo_matches)
        if not matches:
            return {}
        row, other, reason = max(matches, key=lambda m: _story_richness(m[1]))
        keep_old = _story_richness(other) >= _story_richness(profile)
        self._topic_log(c, 'content_skip' if keep_old else 'content_replace',
                        dict(json.loads(source['item']), link=url), source['source_time'],
                        dict(row, source=json.loads(row['item']).get('source', '')), reason, 1,
                        abs(source['source_time']-row['source_time']) / 3600000,
                        {'kept_score': max(_story_richness(other), _story_richness(profile))})
        if keep_old and not source['body_file']:
            c.execute("UPDATE articles SET state='evicted',error=?,retry_at=0 WHERE url=?",
                      ('本文重複:' + row['url'], url))
            c.execute('DELETE FROM asset_claims WHERE article=?', (url,))
            return None
        incumbent = bool(source['body_file'] and source['ready_time'])
        if keep_old and incumbent:
            # A previously published URL may be open or cached: retain its
            # lease, revision, backing body and read status.
            losers, winner = [source], row['url']
        else:
            losers, winner = [m[0] for m in matches], url
        # When an existing standby copy is richer, move it to the slot
        # readers already see. Do this in either indexing order. Never
        # invent a release timestamp or move a visible winner into standby.
        winner_row = row if keep_old else source
        inherits = not incumbent or not (winner_row['release_time'] or 0)
        donor = max(losers, key=lambda old: old['release_time'] or 0) if inherits else None
        if incumbent and donor and donor['release_time']:
            c.execute('UPDATE articles SET release_time=? WHERE url=?', (donor['release_time'], winner))
            c.execute('DELETE FROM replacement_slots WHERE url=?', (donor['url'],))
        for old in losers:
            if donor is None or donor['url'] != old['url']:
                self._remember_vacancy(c,old)
            c.execute("""UPDATE articles SET state='retired',error=?,view_until=MAX(view_until,?),retry_at=0
                         WHERE url=?""", ('本文重複:' + winner, now/1000 + 600, old['url']))
            c.execute('DELETE FROM asset_claims WHERE article=?', (old['url'],))
            c.execute('''INSERT INTO shared_reads(url,read_at) SELECT ?,read_at FROM shared_reads WHERE url=?
                         ON CONFLICT(url) DO UPDATE SET read_at=MAX(read_at,excluded.read_at)''',
                      (winner, old['url']))
            self._forget_story(c, old['url'])
        if keep_old:
            return None
        inherited = donor if donor is not None else winner_row
        return dict(ready_time=inherited['ready_time'], release_time=inherited['release_time'])

    def _remember_vacancy(self, c, old):
        cutoff = self._buffer_cutoff(c)
        slot = old['release_time'] or 0
        if cutoff and 0 < slot <= cutoff and old['ready_time']:
            c.execute('INSERT OR IGNORE INTO replacement_slots VALUES (?,?,?)',
                      (old['url'], slot, old['ready_time']))

    def _refill_duplicates(self, c):
        # Fill only verified losses of committed articles (duplicate or invalid).
        # Never consume a new article or bypass the viewer's release cadence.
        slots = c.execute('SELECT * FROM replacement_slots ORDER BY release_time DESC LIMIT 20').fetchall()
        cutoff = self._buffer_cutoff(c) if slots else None
        if not cutoff:
            return 0
        total = c.execute('''SELECT COUNT(*) FROM articles WHERE state IN ('ready','retry','preparing')
                           AND body_file IS NOT NULL AND schema_version>=? AND release_time>0 AND release_time<=?''',
                          (VIEW_SCHEMA_MIN, cutoff)).fetchone()[0]
        updated = 0
        for slot in slots:
            if total < MAX_BODY_CACHE:
                next_item = c.execute('''SELECT url FROM articles WHERE state='ready' AND body_file IS NOT NULL
                       AND release_time=0 AND ready_time IS NOT NULL AND schema_version>=?
                       ORDER BY source_time DESC,ready_time DESC,url LIMIT 1''', (VIEW_SCHEMA_MIN,)).fetchone()
                if not next_item:
                    break
                c.execute('UPDATE articles SET release_time=? WHERE url=?',
                          (min(slot['release_time'], cutoff), next_item['url']))
                updated += 1
                total += 1
            # The old bytes remain leased. If repair completes later, keep
            # that generation as hidden standby instead of filling this slot twice.
            c.execute('''UPDATE articles SET release_time=0 WHERE url=? AND schema_version<?
                         AND ready_time=? AND release_time=?''',
                      (slot['url'], VIEW_SCHEMA_MIN, slot['ready_time'], slot['release_time']))
            c.execute('DELETE FROM replacement_slots WHERE url=?', (slot['url'],))
        return updated

    def index_existing(self, limit=24):
        """Incrementally index older snapshots without rescanning all HTML on each poll."""
        with self.connect() as c:
            rows = c.execute('''SELECT a.url,a.revision,a.body_file FROM articles a
                  LEFT JOIN article_fingerprints f ON a.url=f.url AND a.revision=f.revision
                  WHERE a.state='ready' AND a.schema_version>=? AND a.body_file IS NOT NULL
                    AND f.url IS NULL ORDER BY a.release_time DESC,a.ready_time DESC LIMIT ?''',
                             (VIEW_SCHEMA_MIN, max(1, min(int(limit), 64)))).fetchall()
        count = 0
        for entry in rows:
            url = entry['url']
            path = self.bodies/entry['body_file']
            try:
                if entry['body_file'] not in self._body_names(url) or path.is_symlink():
                    raise ValueError('invalid body file')
                if path.stat().st_size > 16000000:
                    raise ValueError('oversized body')
                body = json.loads(path.read_bytes())
                if (body.get('url') != url or body.get('revision') != entry['revision'] or
                        not body.get('complete') or not body.get('html') or
                        self._snapshot_revision(body, body.get('assets') or []) != entry['revision']):
                    raise ValueError('inconsistent generation')
                parsed = _StoryText()
                parsed.feed(body['html'])
                parsed.close()
                profile = parsed.profile(url, body)
                photo_matches = self._matching_photos(url,profile,body.get('assets') or ())
            except (ValueError, OSError, KeyError, AttributeError, TypeError, UnicodeError, RecursionError):
                self.fail(url,'本文の完全性が未確認',observed=(entry['body_file'],entry['revision']))
                continue
            with self.connect() as c:
                c.execute('BEGIN IMMEDIATE')
                row = c.execute("""SELECT * FROM articles WHERE url=? AND body_file=? AND revision=? AND state='ready'""",
                                (url, entry['body_file'], entry['revision'])).fetchone()
                if not row:
                    continue
                # A valid old body is still readable until replacement. A bad
                # body has no place in discovery, counts or the new buffer.
                if parsed.damaged or not profile['rendered'] or profile['missing'] or profile['required_failed']:
                    self._remember_vacancy(c,row)
                    self._forget_story(c, url)
                    c.execute("""UPDATE articles SET state='retry',attempts=0,retry_at=0,
                              schema_version=0,error='表示品質チェックによる優先再抽出' WHERE url=?""", (url,))
                    continue
                inherited = self._retain_richest(c, row, profile, time.time()*1000,photo_matches)
                if inherited is not None:
                    self._remember_story(c, url, entry['revision'], profile)
                    if not body.get('quality'):
                        priority = 0 if profile['ambiguous'] else (1 if profile['host'] in
                            ('itaishinja.com', 'ryusoku.com', 'gahalog.2chblog.jp', 'fesoku.net') else 2)
                        c.execute('INSERT OR REPLACE INTO quality_review VALUES (?,?,?)',
                                  (url,entry['revision'],priority))
                count += 1
        return count

    def queue_quality_review(self, limit=2):
        """Drain one small batch per existing audit, behind new articles.

        The queue is keyed by revision. A failed rebuild cannot re-enqueue
        itself after max attempts, and a newer generation wins every race.
        """
        with self.connect() as c:
            c.execute('BEGIN IMMEDIATE')
            if c.execute("""SELECT 1 FROM articles WHERE state IN ('retry','preparing')
                              AND error LIKE '記事品質: 旧版照合%' LIMIT 1""").fetchone():
                return 0
            rows=c.execute("""SELECT a.url FROM quality_review q JOIN articles a
                           ON a.url=q.url AND a.revision=q.revision
                           WHERE a.state='ready' AND a.body_file IS NOT NULL AND a.schema_version>=?
                           ORDER BY q.priority, a.release_time DESC, a.ready_time DESC LIMIT ?""",
                           (VIEW_SCHEMA_MIN, max(0,min(2,int(limit))))).fetchall()
            for row in rows:
                c.execute("""UPDATE articles SET state='retry',attempts=0,retry_at=0,
                          error='記事品質: 旧版照合' WHERE url=?""",(row['url'],))
                c.execute('DELETE FROM quality_review WHERE url=?',(row['url'],))
            return len(rows)

    def publish(self, url, snapshot):
        if _publisher_listing(url) or _publisher_listing(snapshot.get('original_url')):
            raise ValueError('記事対象外:記事一覧ページ')
        if snapshot.get('schema') != SCHEMA or not snapshot.get('complete'):
            raise ValueError('incomplete snapshot')
        if not _visible_text(snapshot.get('html')) or not _visible_text(snapshot.get('title')):
            raise ValueError('empty extracted article')
        quality = snapshot.get('quality') or {}
        if quality.get('version') == 2:
            # Compare the exact worker bytes before legacy URL repairs.
            if quality.get('markup_sha256') != hashlib.sha256(snapshot['html'].encode('utf-8')).hexdigest():
                raise ValueError('記事品質: 照合済みの本文と保存前の内容が不一致')
        structured = (snapshot.get('comment_stats') or {}).get('kind') == 'structured'
        ordered = (quality.get('forum') or {}).get('ordered')
        markup=restore_image_fallbacks(snapshot['html'])
        if quality.get('version')==2 and markup!=snapshot['html']:
            # The incoming bytes were verified above. Only the deterministic
            # loopback URL repair may change the bytes sent to the reader.
            quality=dict(quality,markup_sha256=hashlib.sha256(markup.encode('utf-8')).hexdigest())
            snapshot=dict(snapshot,quality=quality)
        snapshot=dict(snapshot,html=markup)
        assets = set(snapshot.get('assets') or [])
        if any(is_removal_asset(path) for path in assets):
            raise ValueError('記事品質: Imgurの削除案内は画像の再取得が必要です')
        if snapshot.get('thumb') not in assets:
            raise ValueError('thumbnail not prepared')
        # Serialized DOM cannot retain live proxies, blob URLs, scripts or remote src attributes.
        check = _PublicationCheck(assets, structured, ordered)
        boundaries = check.boundaries
        check.feed(snapshot['html'])
        check.close()
        if check.unit or check.card:
            raise ValueError('記事品質: 途中で切れたレスまたは読者コメント')
        evidence = check.profile(url, snapshot)
        if check.damaged:
            raise ValueError('記事品質: タイトルまたは本文の文字化けを検出')
        if not check.content or not evidence['rendered']:
            raise ValueError('empty extracted article')
        if quality:
            if quality.get('reader_comments') != evidence['comments']:
                raise ValueError('記事品質: 読者コメントが抽出件数と不一致')
            forum = quality.get('forum') or {}
            if forum.get('ordered'):
                # Independently check serialized order. A repeated community
                # number is legitimate, a repeated local position is not.
                empty = forum.get('sourceEmpty') or []
                if not isinstance(empty, list) or not all(isinstance(x, str) for x in empty):
                    raise ValueError('記事品質: レス空欄の記録が不正')
                blanks = set(empty)
                previous = (0, 0)
                verified = position = 0
                while position < len(boundaries):
                    kind, seq = boundaries[position]
                    match = re.fullmatch(r'(?:p([1-9]\d{0,3})_)?([1-9]\d{0,6})', seq or '')
                    if not match or kind != 'data-reader-head':
                        raise ValueError('記事品質: レス番号または見出しが欠落')
                    at = (int(match[1] or 1), int(match[2]))
                    if at <= previous:
                        raise ValueError('記事品質: レスの重複または掲載順が不一致')
                    previous = at
                    position += 1
                    if seq in blanks:
                        blanks.remove(seq)
                        continue
                    if position >= len(boundaries) or boundaries[position] != ('data-reader-post', seq):
                        raise ValueError('記事品質: レスの見出しと本文が不一致')
                    position += 1
                    verified += 1
                if blanks or len(set(empty)) != len(empty) or verified != forum.get('source') or verified != check.replies:
                    raise ValueError('記事品質: レス照合件数が不一致')
            if forum.get('measured',0) > forum.get('retained',0):
                raise ValueError('記事品質: レスの欠落を検出')
            if forum.get('strict') and (forum.get('source') != evidence['replies'] or
                                        forum.get('identified') != evidence['replies']):
                raise ValueError('記事品質: 保存時のレス件数が不一致')
            if evidence['missing']:
                raise ValueError('記事品質: 本文の画像を取得できません')
            for warning in snapshot.get('warnings') or ():
                if _lost_media(warning):
                    raise ValueError('記事品質: 必須メディア未完了 ('+str(warning.get('media_type','image'))[:40]+')')
        stats = snapshot.get('comment_stats') or {}
        if stats.get('kind')=='structured' and not (stats.get('verified',stats.get('expected')) ==
                                                    stats.get('expected') == stats.get('appended') ==
                                                    stats.get('final') == evidence['comments']):
            raise ValueError('記事品質: 読者コメントが不足')
        if check.discussion:
            evidence['discussion'] = min(600, check.discussion)
        photo_matches = self._matching_photos(url,evidence,assets)
        now = time.time()*1000
        with self._publication() as (c, staged):
            for asset in assets:
                path = self.asset_path(asset)
                if path.is_symlink() or not path.is_file() or path.stat().st_size == 0:
                    raise ValueError('missing asset: '+asset)
            previous = c.execute('SELECT * FROM articles WHERE url=?', (url,)).fetchone()
            if not previous:
                raise ValueError('unknown candidate')
            if previous['state'] == 'ready':
                try:
                    self._topic_upsert_history(c,url,json.loads(previous['item']),float(previous['source_time'] or 0))
                except Exception:
                    pass
                return previous['ready_time']
            # v0.1.102 publication ordering:
            # - The first successful completed snapshot is new *now*, even when this URL had
            #   an old legacy/raw public timestamp or spent time in retry/failed.
            # - A rebuild of an article that was already completed keeps its original
            #   ready_time, so manual/quality reprepare does not make an old read article
            #   jump back to the top.
            restoring = bool(not previous['body_file'] and previous['ready_time'] and previous['release_time'] and previous['revision'])
            was_completed = restoring or bool(previous['body_file'] and previous['ready_time'])
            publish_time = previous['ready_time'] if was_completed else now
            marker=self._buffer_cutoff(c)
            # Only the viewer-active release pump rotates a full 500.
            if was_completed:
                # Keep hidden standby (0) hidden through reprepare.
                previous_release=previous['release_time']
                release_time=float(previous_release) if previous_release is not None else float(previous['ready_time'] or 0)/1000.0
            elif marker is None:
                release_time=publish_time/1000.0
            else:
                # v0.1.248: a completed article always enters the hidden standby
                # stock after the initial committed 500. The old special case
                # published fresh (<20 min) articles directly, bypassing the
                # standby inventory and releasing one at a time even with no
                # viewer. The *only* path from hidden to new is the viewer-active,
                # five-second release pump (up to two prepared articles per tick).
                # Previously completed articles retain their release_time above.
                release_time=0.0
            if not restoring:
                if was_completed and previous['schema_version'] >= VIEW_SCHEMA_MIN:
                    prior = c.execute('SELECT data FROM article_fingerprints WHERE url=? AND revision=?',
                                      (url, previous['revision'])).fetchone()
                    if prior:
                        old = json.loads(prior['data'])
                        if ((old['words'] >= 500 and evidence['words'] < old['words'] * .40 and
                             len(evidence['images']) <= len(old['images'])) or
                            (old['comments'] >= 10 and evidence['comments'] < old['comments'] * .5) or
                            (old['replies'] >= 8 and evidence['replies'] < old['replies'] * .5 and
                             evidence['words'] < old['words'] * .8)):
                            raise ValueError('記事品質: 再抽出で既存の本文・レス・読者コメントが減少')
                inherited = self._retain_richest(c, previous, evidence, now,photo_matches)
                if inherited is None:
                    return None
                if inherited:
                    if not was_completed:
                        publish_time = inherited['ready_time']
                    release_time = inherited['release_time']
                # Publication before the next audit cancels a pending fill.
                c.execute('DELETE FROM replacement_slots WHERE url=?', (url,))
            revision = self._snapshot_revision(snapshot, assets)
            snapshot = dict(snapshot, source_time=previous['source_time'], ready_time=publish_time, url=url, revision=revision)
            encoded = json.dumps(snapshot, ensure_ascii=False, separators=(',',':')).encode()
            name = self._stage_body(c, staged, url, previous['body_file'], encoded)
            # The DB transaction is the only publication point, AFTER files are durable.
            c.execute("UPDATE articles SET state='ready',ready_time=?,release_time=?,body_file=?,assets=?,title=?,thumb=?,error=NULL,attempts=0,retry_at=0,schema_version=?,revision=? WHERE url=?",
                      (publish_time, release_time, name, json.dumps(sorted(assets)),snapshot['title'],snapshot['thumb'],SCHEMA,revision,url))
            if not restoring:
                self._remember_story(c, url, revision, evidence)
            if restoring:
                # Keep the restored snapshot out of the new buffer and standby inventory.
                c.execute("UPDATE articles SET state='retired' WHERE url=?",(url,))
                c.execute("DELETE FROM raw_gc WHERE url=?",(url,))
                c.execute("DELETE FROM asset_claims WHERE article=?",(url,))
                return publish_time
            try:
                self._topic_upsert_history(c,url,json.loads(previous['item']),float(previous['source_time'] or 0))
            except Exception:
                pass
            c.execute('DELETE FROM asset_claims WHERE article=?',(url,))
            old=c.execute("SELECT value FROM status WHERE key='initial_completed'").fetchone()
            completed=set(json.loads(old['value'])) if old else set()
            initial=c.execute("SELECT value FROM status WHERE key='initial_urls'").fetchone()
            if initial and url in json.loads(initial['value']):completed.add(url)
            c.execute('INSERT OR REPLACE INTO status VALUES (?,?)',('initial_completed',json.dumps(sorted(completed))))
            marker=c.execute("SELECT value FROM status WHERE key='new_buffer_cutoff'").fetchone()
            if marker is None:
                ready_n=int(c.execute("SELECT COUNT(*) FROM articles WHERE body_file IS NOT NULL AND ready_time IS NOT NULL AND release_time>0 AND schema_version>=? AND state IN ('ready','retry','preparing')",(VIEW_SCHEMA_MIN,)).fetchone()[0] or 0)
                if ready_n>=MAX_BODY_CACHE:
                    newest=c.execute("SELECT MAX(release_time) t FROM articles WHERE body_file IS NOT NULL AND ready_time IS NOT NULL AND release_time>0 AND state IN ('ready','retry','preparing')").fetchone()['t']
                    if newest:c.execute('INSERT OR REPLACE INTO status VALUES (?,?)',('new_buffer_cutoff',json.dumps(float(newest))))
        return publish_time

    def recover_published(self, url, allowed, manual=False):
        """Restore a previously released, expired list entry, never an arbitrary URL."""
        with self.connect() as c:
            c.execute('PRAGMA busy_timeout=350')
            c.execute('BEGIN IMMEDIATE')
            row=c.execute("SELECT * FROM articles WHERE url=?",(url,)).fetchone()
            if not row or not row['ready_time'] or not row['revision'] or not row['release_time'] or (row['error'] or '').startswith('許可サイト外'):
                return 'unavailable'
            try:
                item=json.loads(row['item'])
            except (ValueError,TypeError):
                return 'unavailable'
            if not isinstance(item,dict) or item.get('link')!=url or item.get('source') not in allowed:
                return 'unavailable'
            if row['body_file']:
                if row['state'] in ('ready','retired','retry','preparing'):
                    c.execute("UPDATE articles SET view_until=MAX(view_until,?) WHERE url=?",(time.time()+3600,url))
                    return 'leased'
                return 'unavailable'
            if row['state'] in ('retry','preparing'):
                return 'preparing'
            if row['state']=='failed' and not manual:
                return 'failed'
            if row['state'] not in ('failed','evicted'):
                return 'unavailable'
            if c.execute("SELECT COUNT(*) FROM articles WHERE state IN ('retry','preparing') AND ready_time IS NOT NULL AND body_file IS NULL").fetchone()[0]>=24:
                return 'busy'
            c.execute("""UPDATE articles SET state='retry',attempts=0,retry_at=0,
                view_until=MAX(view_until,?),error='優先再抽出:一覧の保存期限切れ' WHERE url=?""",(time.time()+600,url))
            return 'preparing'

    def reprepare(self, url):
        """Queue one already-published article for extraction rebuild without changing its ready_time."""
        with self.connect() as c:
            row=c.execute("SELECT state,ready_time,item FROM articles WHERE url=?",(url,)).fetchone()
            if not row:return False
            if row['state']=='preparing':return True
            if row['state']=='pending':return True
            if row['state']=='failed':
                c.execute("UPDATE articles SET state='retry',retry_at=0,attempts=0,error='表示品質チェックによる優先再抽出' WHERE url=?",(url,))
                return True
            if row['state']=='retry':
                c.execute("UPDATE articles SET retry_at=0,attempts=0,error='表示品質チェックによる優先再抽出' WHERE url=?",(url,))
                return True
            if row['state'] not in ('ready','retired'):return False
            c.execute("UPDATE articles SET state='retry',retry_at=0,attempts=0,error='表示品質チェックによる優先再抽出' WHERE url=?",(url,))
        return True

    def _buffer_cutoff(self, c):
        row=c.execute("SELECT value FROM status WHERE key='new_buffer_cutoff'").fetchone()
        if not row:return None
        try:return float(json.loads(row['value']))
        except Exception:return None


    def _rotation_rows(self, c, latest, stock):
        """Use newly completed articles below target, never drain old reserves."""
        marker = c.execute("SELECT value FROM status WHERE key='rotation_reserve_ms'").fetchone()
        # On upgrade, discard the stale b300/301 migration boundary.
        # Releases are in seconds, completion times in milliseconds.
        try:
            since = float(marker['value']) if marker else latest * 1000
            if not math.isfinite(since) or since <= 0:
                raise ValueError
        except (TypeError, ValueError):
            since = latest * 1000
        full = stock >= self._standby_target(c)
        rows = c.execute("""SELECT url FROM articles
          WHERE schema_version>=? AND body_file IS NOT NULL AND ready_time IS NOT NULL
            AND release_time<=0 AND state='ready' AND (? OR ready_time>?)
          ORDER BY source_time DESC,ready_time DESC,url LIMIT ?""",
          (VIEW_SCHEMA_MIN,full,since,FULL_BUFFER_SWAP_BATCH)).fetchall()
        return rows, since

    @staticmethod
    def _last_release_ms(c, full):
        key = 'auto_slide_last_ms' if full else 'standby_last_release_ms'
        row = c.execute("SELECT value FROM status WHERE key=?", (key,)).fetchone()
        try:
            return float(row['value']) if row else 0
        except (ValueError, TypeError):
            return 0

    def _release_delay(self, c, full, now_ms):
        interval = FULL_BUFFER_SWAP_INTERVAL_SECONDS if full else STANDBY_INTERVAL_SECONDS
        last = self._last_release_ms(c, full)
        with self._release_clock_lock:
            local = self._release_clock.get(full)
        if local is not None and local[0] == last:
            # This server saw the commit. A manual HTTP request must use the
            # same clock as the pump, even across a wall-clock correction.
            return max(0, interval - (time.monotonic() - local[1]))
        # On restart or after a different writer, use the persisted gate.
        # A backward wall-clock step must not freeze the pump for hours.
        # Tolerate small NTP corrections without allowing two quick batches.
        elapsed = now_ms - last
        if not math.isfinite(elapsed) or last <= 0 or elapsed < -interval * 1000:
            return 0
        return max(0, interval * 1000 - elapsed) / 1000

    def _slide_full_new_buffer(self, c):
        """Advance the cutoff and publish exactly as many rows in one transaction."""
        cutoff = self._buffer_cutoff(c)
        if cutoff is None:
            return 0
        oldest = c.execute("""SELECT release_time FROM articles
          WHERE schema_version>=? AND body_file IS NOT NULL AND ready_time IS NOT NULL
            AND release_time>? AND state IN ('ready','retry','preparing')
          ORDER BY release_time ASC,url ASC LIMIT ?""",
          (VIEW_SCHEMA_MIN,cutoff,MAX_NEW_BUFFER+1)).fetchall()
        if len(oldest) != MAX_NEW_BUFFER:
            return 0
        stock = c.execute("""SELECT COUNT(*) FROM articles
          WHERE schema_version>=? AND body_file IS NOT NULL AND ready_time IS NOT NULL
            AND release_time<=0 AND state='ready'""", (VIEW_SCHEMA_MIN,)).fetchone()[0]
        newest = float(oldest[-1]['release_time'])
        standby, since = self._rotation_rows(c, newest, stock)
        batch = len(standby)
        if not batch:
            return 0
        boundary = float(oldest[batch-1]['release_time'])
        if boundary<=cutoff or float(oldest[batch]['release_time'])<=boundary:
            # Never advance a timestamp cutoff across a tied batch boundary.
            return 0
        now_ms=int(time.time()*1000)
        if self._release_delay(c, True, now_ms):
            return 0
        # All updates use the release_waiting BEGIN IMMEDIATE transaction.
        # Other readers see the old or new 500, not the intermediate 480.
        # A full refill becomes reserve after one batch. Use only completions
        # visible in this transaction. Below target keep the boundary fixed
        # so a burst of more than one batch survives the next tick.
        if stock >= self._standby_target(c):
            since = c.execute("""SELECT MAX(ready_time) FROM articles
              WHERE schema_version>=? AND body_file IS NOT NULL AND ready_time IS NOT NULL
                AND release_time<=0 AND state='ready'""", (VIEW_SCHEMA_MIN,)).fetchone()[0]
        c.execute("INSERT OR REPLACE INTO status(key,value) VALUES ('rotation_reserve_ms',?)",
                  (json.dumps(since),))
        released_at=max(time.time(),newest+0.001)
        c.execute('INSERT OR REPLACE INTO status(key,value) VALUES (?,?)',
                  ('new_buffer_cutoff',json.dumps(boundary)))
        for i,row in enumerate(standby):
            c.execute("UPDATE articles SET release_time=? WHERE url=?",
                      (released_at+(batch-i)*0.000001,row['url']))
        previous=c.execute("SELECT value FROM status WHERE key='auto_slide_total'").fetchone()
        try:
            cumulative=int(json.loads(previous['value'])) if previous else 0
        except (TypeError,ValueError):
            cumulative=0
        c.execute('INSERT OR REPLACE INTO status(key,value) VALUES (?,?)',
                  ('auto_slide_total',json.dumps(cumulative+batch)))
        c.execute('INSERT OR REPLACE INTO status(key,value) VALUES (?,?)',
                  ('auto_slide_last_ms',json.dumps(time.time()*1000)))
        return batch

    def buffer_count(self):
        with self.connect() as c:
            cutoff=self._buffer_cutoff(c)
            if cutoff is None:return 0
            return int(c.execute("""SELECT COUNT(*) FROM articles
              WHERE schema_version>=? AND body_file IS NOT NULL AND ready_time IS NOT NULL
                AND release_time>? AND state IN ('ready','retry','preparing')""",
                (VIEW_SCHEMA_MIN,cutoff)).fetchone()[0] or 0)

    def new_buffer_status(self):
        """Small read-only 5-second poll; avoids sending 500-1000 article rows."""
        with self.connect() as c:
            c.execute('BEGIN')
            raw_cutoff=self._buffer_cutoff(c)
            cutoff=float(raw_cutoff or 0)
            # A fresh server has no committed 500-item cutoff yet. Treat its
            # initial visible articles as the base list, not as 500 new ones.
            if raw_cutoff is None:
                count=0
                latest=0.0
            else:
                current=c.execute("""SELECT COUNT(*) n,COALESCE(MAX(release_time),0) latest
                  FROM articles WHERE schema_version>=?
                    AND body_file IS NOT NULL AND ready_time IS NOT NULL
                    AND release_time>? AND state IN ('ready','retry','preparing')""",
                    (VIEW_SCHEMA_MIN,cutoff)).fetchone()
                count=int(current['n'] or 0)
                latest=float(current['latest'] or 0)
            ready=c.execute("""SELECT COUNT(*) n FROM articles
              WHERE schema_version>=? AND body_file IS NOT NULL AND ready_time IS NOT NULL
                AND release_time<=0 AND state='ready'""",
                (VIEW_SCHEMA_MIN,)).fetchone()
            target_row=c.execute("SELECT value FROM status WHERE key='standby_target'").fetchone()
            try:target=self._clamp_standby_target(json.loads(target_row['value'])) if target_row else DEFAULT_STANDBY
            except (ValueError,TypeError):target=DEFAULT_STANDBY
            standby=int(ready['n'] or 0)
            eligible = count == MAX_NEW_BUFFER and bool(self._rotation_rows(c, latest, standby)[0])
            wait = self._release_delay(c, count >= MAX_NEW_BUFFER, time.time() * 1000)
        return {
            'ok':True,
            'initial_complete':raw_cutoff is not None,
            'release_wait_seconds':math.ceil(wait),
            'full_buffer_swap_seconds':FULL_BUFFER_SWAP_INTERVAL_SECONDS,
            'new_buffer':min(MAX_NEW_BUFFER,count),
            'new_max':MAX_NEW_BUFFER,
            'new_buffer_cutoff':cutoff,
            'latest_new_release_time':latest,
            'standby_ready':standby,
            'standby_target':target,
            'standby_full':standby>=target,
            'auto_slide_eligible':eligible,
            'auto_slide_waiting_for_standby':count==MAX_NEW_BUFFER and not eligible,
            'full_buffer_swap_batch':FULL_BUFFER_SWAP_BATCH,
        }

    def release_waiting(self):
        """Manual requests use exactly the same transaction as the viewer pump."""
        result, _ = self.release_tick()
        return result

    def release_tick(self):
        """Return the publication result and remaining sleep after commit/close."""
        with self.connect() as c:
            c.execute('PRAGMA busy_timeout=1500')
            c.execute('BEGIN IMMEDIATE')
            result=self._release_batch(c, time.time())
            delay=STANDBY_INTERVAL_SECONDS
            if result['released']:
                full=bool(result['slid_count'])
                stamp=self._last_release_ms(c, full)
                # A write can take seconds before readers see anything. Deduct
                # only work done after commit (e.g. closing the connection).
                with self._release_clock_lock:
                    c.commit()
                    start=time.monotonic()
                    self._release_clock[full]=(stamp,start)
            else:
                start=time.monotonic()
                if result['standby']:
                    # A manual release can split a tick. Wait just the rest.
                    remaining=self._release_delay(c, result['new_buffer']>=MAX_NEW_BUFFER, time.time()*1000)
                    if remaining:
                        delay=min(delay,remaining)
        elapsed=time.monotonic()-start
        if not 0<=elapsed<STANDBY_INTERVAL_SECONDS:
            # Never catch up missed publications after a long stall.
            return result,STANDBY_INTERVAL_SECONDS
        return result,max(0.05,delay-elapsed)

    def _release_batch(self, c, now):
        """Grow by at most two, or atomically rotate up to 20 if full."""
        now_ms=now*1000.0
        cutoff=self._buffer_cutoff(c)
        if cutoff is None:
            return {'released':False,'released_count':0,'new_buffer':0,'standby':0,'next_interval_seconds':5,'slid_count':0}
        slid=self._slide_full_new_buffer(c)
        cutoff=self._buffer_cutoff(c)
        target_row=c.execute("SELECT value FROM status WHERE key='standby_target'").fetchone()
        try:target=self._clamp_standby_target(json.loads(target_row['value'])) if target_row else DEFAULT_STANDBY
        except Exception:target=DEFAULT_STANDBY
        visible=int(c.execute("""SELECT COUNT(*) FROM articles
          WHERE schema_version>=? AND body_file IS NOT NULL AND ready_time IS NOT NULL
            AND release_time>? AND state IN ('ready','retry','preparing')""",
            (VIEW_SCHEMA_MIN,cutoff)).fetchone()[0] or 0)
        # Only immediately releasable ready rows count as standby stock.
        # Retrying/preparing rows have old metadata but cannot be released.
        standby=int(c.execute("""SELECT COUNT(*) FROM articles
          WHERE schema_version>=? AND body_file IS NOT NULL AND ready_time IS NOT NULL
            AND release_time<=0 AND state='ready'""",
            (VIEW_SCHEMA_MIN,)).fetchone()[0] or 0)
        interval=STANDBY_INTERVAL_SECONDS
        if visible>=MAX_NEW_BUFFER or standby<=0 or self._release_delay(c, False, now_ms):
            return {'released':bool(slid),'released_count':slid,'new_buffer':visible,'standby':standby,'standby_target':target,
                    'next_interval_seconds':interval,'max_new':MAX_NEW_BUFFER,'slid_count':slid}
        release_count=max(0,min(STANDBY_BATCH,MAX_NEW_BUFFER-visible,standby))
        rows=c.execute("""SELECT url FROM articles
          WHERE schema_version>=? AND body_file IS NOT NULL AND ready_time IS NOT NULL
            AND release_time<=0 AND state='ready'
          ORDER BY source_time DESC,ready_time DESC,url LIMIT ?""",(VIEW_SCHEMA_MIN,release_count)).fetchall()
        if not rows:
            return {'released':bool(slid),'released_count':slid,'new_buffer':visible,'standby':standby,'standby_target':target,
                    'next_interval_seconds':interval,'max_new':MAX_NEW_BUFFER,'slid_count':slid}
        total=len(rows)
        # Keep publication order monotonic across wall-clock corrections.
        newest=c.execute("""SELECT MAX(release_time) FROM articles
           WHERE release_time>? AND state IN ('ready','retry','preparing')
           AND body_file IS NOT NULL AND ready_time IS NOT NULL
           AND schema_version>=?""",(cutoff,VIEW_SCHEMA_MIN)).fetchone()[0]
        released_at=max(now, float(newest or cutoff)+0.001)
        for i,row in enumerate(rows):
            c.execute("UPDATE articles SET release_time=? WHERE url=?",
                      (released_at+(total-i)*0.000001,row['url']))
        c.execute('INSERT OR REPLACE INTO status(key,value) VALUES (?,?)',('standby_last_release_ms',json.dumps(time.time()*1000)))
        visible+=total;standby=max(0,standby-total)
        return {'released':True,'released_count':total,'new_buffer':visible,'standby':standby,'standby_target':target,
                'next_interval_seconds':interval,'max_new':MAX_NEW_BUFFER,'slid_count':slid}

    def consume_new_buffer(self, through=None):
        """Atomically acknowledge just the new rows the viewer actually saw.

        ``through`` is the latest new release timestamp advertised with the
        previous ready-list response, in seconds. Rows released afterward are
        not silently consumed. This is idempotent on retry and never rolls the
        cutoff backward. File cleanup is deliberately not run on this hot path:
        the server schedules maintenance after responding to the HTTP caller.
        """
        try:
            bound=float(through) if through is not None else None
            if bound is not None and (not (0 < bound < 10**12)):
                raise ValueError('invalid through timestamp')
        except (TypeError,ValueError,OverflowError):
            raise ValueError('invalid through timestamp') from None
        with self.connect() as c:
            # Leave time for list delivery within the phone's request deadline.
            c.execute('PRAGMA busy_timeout=3500')
            c.execute('BEGIN IMMEDIATE')
            old=self._buffer_cutoff(c)
            cutoff=float(old or 0)
            query="""SELECT MAX(release_time) t, COUNT(*) n FROM articles
              WHERE schema_version>=? AND body_file IS NOT NULL AND ready_time IS NOT NULL
                AND release_time>? AND state IN ('ready','retry','preparing')"""
            args=[VIEW_SCHEMA_MIN,cutoff]
            if bound is not None:
                query+=" AND release_time<=?"
                args.append(bound)
            row=c.execute(query,args).fetchone()
            acknowledged=int(row['n'] or 0)
            newest=float(row['t'] or cutoff)
            if newest>cutoff:
                c.execute('INSERT OR REPLACE INTO status(key,value) VALUES (?,?)',
                          ('new_buffer_cutoff',json.dumps(newest)))
                cutoff=newest
            pending=int(c.execute("""SELECT COUNT(*) FROM articles
              WHERE schema_version>=? AND body_file IS NOT NULL AND ready_time IS NOT NULL
                AND release_time>? AND state IN ('ready','retry','preparing')""",
                (VIEW_SCHEMA_MIN,cutoff)).fetchone()[0] or 0)
            base=int(c.execute("""SELECT COUNT(*) FROM articles
              WHERE schema_version>=? AND body_file IS NOT NULL AND ready_time IS NOT NULL
                AND release_time>0 AND release_time<=? AND state IN ('ready','retry','preparing')""",
                (VIEW_SCHEMA_MIN,cutoff)).fetchone()[0] or 0)
            return {'new_buffer':min(MAX_NEW_BUFFER,pending),
                    'committed':min(MAX_BODY_CACHE,base),
                    'new_buffer_cutoff':cutoff,
                    'consumed_count':acknowledged,
                    'acknowledged_through':bound,
                    'ok':True}

    def completed_count(self):
        with self.connect() as c:
            return int(c.execute("""SELECT COUNT(*) FROM articles
              WHERE schema_version>=? AND body_file IS NOT NULL AND ready_time IS NOT NULL
                AND state IN ('ready','retry','preparing')""",(VIEW_SCHEMA_MIN,)).fetchone()[0] or 0)

    def list_ready(self):
        with self.connect() as c:
            c.execute('BEGIN')
            cutoff=self._buffer_cutoff(c)
            if cutoff is None:
                rows=c.execute("""SELECT url,release_time,view_until,body_file,item,revision,ready_time,source_time,thumb,title FROM articles
                  WHERE schema_version>=? AND body_file IS NOT NULL AND ready_time IS NOT NULL
                    AND release_time>0 AND state IN ('ready','retry','preparing')
                  ORDER BY release_time DESC,url LIMIT ?""",(VIEW_SCHEMA_MIN,MAX_BODY_CACHE)).fetchall()
            else:
                fresh=c.execute("""SELECT url,release_time,view_until,body_file,item,revision,ready_time,source_time,thumb,title FROM articles
                  WHERE schema_version>=? AND body_file IS NOT NULL AND ready_time IS NOT NULL
                    AND release_time>? AND state IN ('ready','retry','preparing')
                  ORDER BY release_time DESC,url LIMIT ?""",(VIEW_SCHEMA_MIN,cutoff,MAX_NEW_BUFFER)).fetchall()
                base=c.execute("""SELECT url,release_time,view_until,body_file,item,revision,ready_time,source_time,thumb,title FROM articles
                  WHERE schema_version>=? AND body_file IS NOT NULL AND ready_time IS NOT NULL
                    AND release_time>0 AND release_time<=? AND state IN ('ready','retry','preparing')
                  ORDER BY release_time DESC,url LIMIT ?""",(VIEW_SCHEMA_MIN,cutoff,MAX_BODY_CACHE)).fetchall()
                # Both ranges are already ordered exactly as app_manifest,
                # including URL ascending for equal publication times.
                rows=list(fresh)+list(base)
            # v0.1.209: any article handed to the visible list gets a short lease.
            # This closes the race where maintain() could retire/remove a body after
            # /api/ready-list returned it but before the user clicked it.
            renew_before=time.time()+300
            visible_urls=[str(r['url']) for r in rows if r['url'] and float(r['view_until'] or 0)<renew_before]
        # A read-only WAL snapshot must not be upgraded into a writer: that
        # fails with SQLITE_BUSY_SNAPSHOT during preparation/maintenance. Lease
        # renewal is best effort and cannot hold article-list responses for 15s.
        self._renew_list_leases(visible_urls)
        items=[]
        for row in rows:
            observed=(row['body_file'],row['revision'])
            try:
                present=_nonempty_file(self.bodies / row['body_file'])
            except OSError:
                present=False
            if not present:
                self.fail(row['url'],'完成本文キャッシュが見つかりません',observed=observed)
                continue
            try:
                item=self._published_item(row)
            except (TypeError,ValueError):
                self.fail(row['url'],'完成一覧メタデータの破損を検出・再準備中',
                          observed=observed,observed_item=row['item'])
                continue
            revision=(row['revision'] or str(int(float(row['ready_time'] or 0))))
            public_time=(float(row['release_time'])*1000.0 if row['release_time'] else float(row['ready_time'] or 0))
            item.update(source_time=row['source_time'],completed_at_ms=row['ready_time'],ready_time=public_time,timestamp=public_time,
                        thumb=row['thumb'],ready=True,title=row['title'],revision=revision)
            items.append(item)
        return items

    def _renew_list_leases(self, urls):
        if not urls:return
        c=None
        try:
            c=sqlite3.connect(self.db,timeout=0.05)
            c.execute('PRAGMA synchronous=NORMAL')
            now=time.time()
            with c:
                for off in range(0,len(urls),400):
                    chunk=urls[off:off+400]
                    marks=','.join('?' for _ in chunk)
                    c.execute(f'UPDATE articles SET view_until=? WHERE view_until<? AND url IN ({marks})',
                              [now+600,now+300,*chunk])
        except sqlite3.OperationalError:
            pass
        finally:
            if c is not None:c.close()

    def app_manifest(self, scope='published'):
        """Return ready articles in priority order, including hidden standby if requested.

        scope=all is used by the native iPhone Wi-Fi archive:
        1) newest unconsumed buffer (up to 500)
        2) committed visible list (500)
        3) private standby stock (configured 500..3000).
        This endpoint is read-only: downloading standby must not publish it.
        """
        include_hidden = scope == 'all'
        with self.connect() as c:
            c.execute('BEGIN')
            cutoff = self._buffer_cutoff(c)
            target_row = c.execute("SELECT value FROM status WHERE key='standby_target'").fetchone()
            try:
                standby_target = self._clamp_standby_target(
                    json.loads(target_row['value'])) if target_row else DEFAULT_STANDBY
            except (ValueError, TypeError, json.JSONDecodeError):
                standby_target = DEFAULT_STANDBY
            rows = []
            def add(sql, params, tier):
                for item in c.execute(sql, params).fetchall():
                    rows.append((item,tier))
            basic = """schema_version>=? AND body_file IS NOT NULL AND ready_time IS NOT NULL
              AND state IN ('ready','retry','preparing')"""
            if not include_hidden or cutoff is None:
                # Preserve the legacy 500-item manifest for callers that do
                # not explicitly request the expanded Wi-Fi archive.
                add("SELECT * FROM articles WHERE "+basic+
                    " AND release_time>0 ORDER BY release_time DESC,url LIMIT ?",
                    (VIEW_SCHEMA_MIN,MAX_BODY_CACHE),'committed')
            else:
                add("SELECT * FROM articles WHERE "+basic+
                    " AND release_time>? ORDER BY release_time DESC,url LIMIT ?",
                    (VIEW_SCHEMA_MIN,cutoff,MAX_NEW_BUFFER),'new')
                add("SELECT * FROM articles WHERE "+basic+
                    " AND release_time>0 AND release_time<=? ORDER BY release_time DESC,url LIMIT ?",
                    (VIEW_SCHEMA_MIN,cutoff,MAX_BODY_CACHE),'committed')
            if include_hidden:
                # Only fully ready hidden records are eligible for background
                # archive; retry/preparing entries must not inflate progress.
                add("""SELECT * FROM articles WHERE schema_version>=?
                  AND body_file IS NOT NULL AND ready_time IS NOT NULL
                  AND release_time<=0 AND state='ready'
                  ORDER BY source_time DESC,ready_time DESC,url LIMIT ?""",
                    (VIEW_SCHEMA_MIN,standby_target),'standby')
            asset_sizes = {r['path']:int(r['size'] or 0) for r in
                           c.execute('SELECT path,size FROM asset_files')}
        out = []
        for row,tier in rows:
            body_path = self.bodies / row['body_file']
            try: body_bytes = int(body_path.stat().st_size)
            except OSError: continue
            if body_bytes <= 0: continue
            try:
                item=self._published_item(row)
                assets=self._published_assets(row)
            except (ValueError,TypeError):
                continue
            asset_bytes = 0
            valid_assets = 0
            for public in assets:
                size = asset_sizes.get(public)
                if size is None:
                    try: size = int(self.asset_path(public).stat().st_size)
                    except OSError: break
                if size<=0:break
                asset_bytes += int(size)
                valid_assets += 1
            if valid_assets!=len(assets):
                continue
            url = str(row['url'] or '')
            out.append({
                'id': hashlib.sha256(url.encode('utf-8')).hexdigest(),
                'url': url,
                'title': str(row['title'] or item.get('title') or ''),
                'source': str(item.get('source') or ''),
                'source_time': float(row['source_time'] or 0),
                'ready_time': (float(row['release_time'])*1000.0
                               if row['release_time'] else float(row['ready_time'] or 0)),
                'tier': tier,
                'thumb': str(row['thumb'] or ''),
                'revision': str(row['revision'] or str(int(float(row['ready_time'] or 0)))),
                'body_bytes': body_bytes,
                'asset_count': valid_assets,
                'asset_bytes': asset_bytes,
                'total_bytes': body_bytes+asset_bytes,
            })
        return out

    @staticmethod
    def _published_assets(row):
        assets=json.loads(row['assets'] or '[]')
        if (not isinstance(assets,list) or
                not all(isinstance(a,str) and ASSET_RE.fullmatch(a) for a in assets) or
                (row['thumb'] and row['thumb'] not in assets)):
            raise ValueError('invalid asset manifest')
        return assets

    def _asset_size(self,public,known):
        # A full digest of every large GIF on each viewer request is
        # unnecessary. The preparer verifies its bytes before publication.
        info=self.asset_path(public).lstat()
        if (not stat.S_ISREG(info.st_mode) or info.st_size<=0 or
                (known is not None and info.st_size!=known)):
            raise ValueError('inconsistent asset size')
        return info.st_size

    def app_article(self, url):
        """One request-scoped connection, two independent reads.

        Do not hold a transaction over file I/O. If a writer publishes a
        different revision between reads the HTTP handler must still see it.
        """
        with self.connect() as reader:
            body = self.article(url, _reader=reader)
            return body, self.app_cache_info(url, _reader=reader) if body else None

    def app_cache_info(self, url, *, _reader=None):
        """Return exact prepared asset inventory for one completed article."""
        with (self.connect() if _reader is None else nullcontext(_reader)) as c:
            row=c.execute("""SELECT url,ready_time,body_file,assets,revision,thumb,state FROM articles WHERE url=?
              AND schema_version>=? AND body_file IS NOT NULL AND ready_time IS NOT NULL
              AND (state='ready' OR state IN ('retry','preparing') OR (state='retired' AND (view_until>? OR url IN (SELECT url FROM article_owners))))""",(url,VIEW_SCHEMA_MIN,time.time())).fetchone()
            if not row:return None
            try:assets=self._published_assets(row)
            except (TypeError,ValueError):assets=None
            # Match article() for still-leased readers, without scanning unrelated assets.
            sizes={}
            for offset in range(0,len(assets or []),500):
                batch=assets[offset:offset+500]
                query='SELECT path,size FROM asset_files WHERE path IN ('+','.join('?' for _ in batch)+')'
                sizes.update((r['path'],int(r['size'] or 0)) for r in c.execute(query,batch))
        entries=[];asset_bytes=0
        try:
            body=(self.bodies/row['body_file']).lstat()
            body_bytes=body.st_size
            if assets is None or not stat.S_ISREG(body.st_mode) or not body_bytes:
                raise ValueError('missing published bytes')
            for public in assets:
                size=sizes.get(public)
                # Retired entries have a separate read lease and may
                # outlive physical cache retention. Never republish them.
                if row['state']!='retired' or size is None:
                    size=self._asset_size(public,size)
                if size<=0:raise ValueError('empty asset')
                asset_bytes+=size
                entries.append({'path':public,'bytes':size})
        except (OSError,ValueError):
            if row['state']!='retired':
                self.fail(url,'端末向けの完成本文または画像のサイズ異常',observed=(row['body_file'],row['revision']))
            return None
        revision=str(row['revision'] or str(int(float(row['ready_time'] or 0))))
        return {
            'id':hashlib.sha256(str(url).encode('utf-8')).hexdigest(),
            'url':str(url),
            'revision':revision,
            'ready_time':float(row['ready_time'] or 0),
            'body_bytes':body_bytes,
            'asset_count':len(entries),
            'asset_bytes':asset_bytes,
            'total_bytes':body_bytes+asset_bytes,
            'assets':entries,
            'videos_cached':False,
        }

    def article(self, url, *, _recheck=True, _reader=None):
        # Fast path: reading an already-prepared article must never wait for a DB write.
        # The viewer renews the lease asynchronously after first paint.
        with (self.connect() if _reader is None else nullcontext(_reader)) as c:
            row=c.execute("""SELECT body_file,revision,state FROM articles WHERE url=?
              AND body_file IS NOT NULL AND ready_time IS NOT NULL
              AND (state='ready' OR state IN ('retry','preparing') OR (state='retired' AND (view_until>? OR url IN (SELECT url FROM article_owners))))
              AND schema_version>=?""", (url,time.time(),VIEW_SCHEMA_MIN)).fetchone()
        if not row:
            return None
        try:
            path=self.bodies / row['body_file']
            st=path.lstat()
            if not stat.S_ISREG(st.st_mode) or st.st_size<=0:
                raise ValueError('invalid published file')
            key=(row['body_file'],st.st_mtime_ns,st.st_size,st.st_ino,row['revision'],st.st_ctime_ns)
            with self._article_cache_lock:
                cached=self._article_cache.get(key)
                if cached is not None:
                    self._article_cache.move_to_end(key)
                    return cached
            value=json.loads(path.read_text(encoding='utf-8'))
            if (not isinstance(value, dict) or value.get('url',url)!=url or
                    not isinstance(value.get('html'),str) or not value['html'].strip()):
                raise ValueError('incomplete published body')
            # Verify the published revision on a cold read. A syntactically
            # valid truncation must not be given the cached identity of the
            # complete article. Preserve the existing legacy/409 paths.
            if re.fullmatch('[0-9a-f]{20}',row['revision'] or ''):
                assets=value.get('assets')
                if (not value.get('complete') or value.get('url')!=url or
                        not isinstance(assets,list) or not all(isinstance(a,str) for a in assets) or
                        self._snapshot_revision(value,assets)!=value.get('revision')):
                    raise ValueError('inconsistent published revision')
            if _recheck and value.get('revision') and value['revision']!=row['revision']:
                # Retry a concurrent change once; the existing HTTP conflict
                # and reconciliation path still handles a stale index.
                return self.article(url, _recheck=False, _reader=_reader)
            value['html']=restore_image_fallbacks(value['html'])
            with self._article_cache_lock:
                # Reuse is bounded to two filenames per URL. Drop stale entries for this slot.
                for old_key in [k for k in self._article_cache if k[0]==row['body_file'] and k!=key]:
                    self._article_cache.pop(old_key,None)
                if st.st_size <= self.ARTICLE_CACHE_BYTES:
                    self._article_cache[key]=value
                    self._article_cache.move_to_end(key)
                    total=sum(k[2] for k in self._article_cache)
                    while (len(self._article_cache)>self.ARTICLE_CACHE_ENTRIES or
                           total>self.ARTICLE_CACHE_BYTES):
                        oldest,_=self._article_cache.popitem(last=False)
                        total-=oldest[2]
            return value
        except (OSError,ValueError,TypeError,RecursionError):
            if _recheck:
                if row['state'] in ('ready','retry','preparing'):
                    fault=self.fail(url,'完成本文キャッシュが見つかりません',
                                    observed=(row['body_file'],row['revision']))
                    if fault is not None:
                        return None
                return self.article(url, _recheck=False, _reader=_reader)
            return None

    def lease(self,url):
        # Lease renewal is best-effort only. Never shorten a longer list-session
        # lease that may already protect this article.
        c=None
        try:
            c=sqlite3.connect(self.db, timeout=0.05)
            c.execute('PRAGMA synchronous=NORMAL')
            now=time.time()
            result=c.execute("""UPDATE articles SET view_until=MAX(view_until,?) WHERE url=?
              AND body_file IS NOT NULL AND ready_time IS NOT NULL
              AND state IN ('ready','retry','preparing','retired')""", (now+600,url))
            c.commit()
            return result.rowcount>0
        except sqlite3.OperationalError:
            return False
        finally:
            if c is not None:c.close()

    def lease_many(self, urls, *, owner='legacy', generation=None, saved=None):
        """Atomically replace one device's complete references. No time-based expiry."""
        if saved is None and generation is None:saved=[]
        if (not isinstance(owner,str) or not re.fullmatch(r'[A-Za-z0-9:_-]{1,96}',owner)
                or not isinstance(urls,list) or not 1<=len(urls)<=MAX_BODY_CACHE+MAX_NEW_BUFFER
                or not isinstance(saved,list) or len(saved)>30000
                or (generation is not None and (type(generation) is not int or not 0<generation<2**63))):
            raise ValueError('invalid retention snapshot')
        if any(not isinstance(u,str) or not u.startswith(('https://','http://')) or len(u)>8192 for u in urls+saved):
            raise ValueError('invalid article URL')
        wanted=set(urls+saved)
        digest=hashlib.sha256(json.dumps(sorted(wanted)).encode()).hexdigest()
        with self.connect() as c:
            c.execute('PRAGMA busy_timeout=1500')
            c.execute('BEGIN IMMEDIATE')
            previous=c.execute('SELECT * FROM retention_heads WHERE owner=?',(owner,)).fetchone()
            if previous and generation is not None and generation<=previous['generation']:
                if generation!=previous['generation'] or digest!=previous['digest']:
                    raise ValueError('outdated retention snapshot')
            if not previous or previous['digest']!=digest:
                old={r[0] for r in c.execute('SELECT url FROM article_owners WHERE owner=?',(owner,))}
                c.executemany('DELETE FROM article_owners WHERE owner=? AND url=?',((owner,u) for u in old-wanted))
                c.executemany('INSERT OR IGNORE INTO article_owners VALUES (?,?)',((owner,u) for u in wanted-old))
                c.execute("DELETE FROM article_owners WHERE owner='upgrade' AND url IN (SELECT url FROM article_owners WHERE owner=?)",(owner,))
            c.execute('INSERT OR REPLACE INTO retention_heads VALUES (?,?,?)',(owner,generation or 0,digest))
            count=c.execute("""SELECT COUNT(*) FROM article_owners o JOIN articles a ON a.url=o.url
                WHERE o.owner=? AND a.body_file IS NOT NULL AND a.ready_time IS NOT NULL""",(owner,)).fetchone()[0]
        return {'requested':len(wanted),'protected':count,'generation':generation}

    def migrate_v0117_targeted_policy(self, version=217):
        """Rebuild VIPPERな俺 after title-anchored body-root fallback fix."""
        key='v0117_targeted_policy_version'
        now=time.time()
        with self.connect() as c:
            row=c.execute('SELECT value FROM status WHERE key=?',(key,)).fetchone()
            try: current=int(json.loads(row['value'])) if row else 0
            except Exception: current=0
            if current>=version:return {'requeued':0}
            rows=c.execute("""SELECT url FROM articles
              WHERE state='ready' AND body_file IS NOT NULL AND ready_time IS NOT NULL
                AND (url LIKE '%://news23vip.livedoor.blog/%'
                     OR url LIKE '%://blog.livedoor.jp/news23vip/%')
              ORDER BY ready_time DESC""").fetchall()
            for i,row in enumerate(rows):
                c.execute("UPDATE articles SET state='retry',attempts=0,retry_at=?,error='v0.1.121 VIPPERな俺本文再抽出' WHERE url=?",
                          (now+1+i*0.15,row['url']))
            c.execute('INSERT OR REPLACE INTO status VALUES (?,?)',(key,json.dumps(version)))
            return {'requeued':len(rows)}


    def migrate_v0118_targeted_policy(self, version=218):
        """Rebuild only GOSSIP after marker-bounded real-comment extraction fix."""
        key='v0118_targeted_policy_version'
        now=time.time()
        with self.connect() as c:
            row=c.execute('SELECT value FROM status WHERE key=?',(key,)).fetchone()
            try: current=int(json.loads(row['value'])) if row else 0
            except Exception: current=0
            if current>=version:return {'requeued':0}
            rows=c.execute("""SELECT url FROM articles
              WHERE (url LIKE '%://gossip1.net/%' OR url LIKE '%://www.gossip1.net/%')
                AND state IN ('ready','retry','failed','pending')
              ORDER BY COALESCE(ready_time,0) DESC, url ASC""").fetchall()
            targets=[];seen=set()
            for r in rows:
                u=r['url']
                if u in seen:continue
                seen.add(u);targets.append(u)
            for i,url in enumerate(targets):
                c.execute("UPDATE articles SET state='retry',attempts=0,retry_at=?,error='v0.1.121 GOSSIP実コメント再抽出' WHERE url=?",
                          (now+1+i*0.12,url))
            c.execute('INSERT OR REPLACE INTO status VALUES (?,?)',(key,json.dumps(version)))
            return {'requeued':len(targets)}

    def migrate_v0119_targeted_policy(self, version=219):
        """Fresh-rebuild only GOSSIP and Esuteru after v0.1.121 comment completeness fixes."""
        key='v0119_targeted_policy_version'
        now=time.time()
        with self.connect() as c:
            row=c.execute('SELECT value FROM status WHERE key=?',(key,)).fetchone()
            try: current=int(json.loads(row['value'])) if row else 0
            except Exception: current=0
            if current>=version:return {'requeued':0}
            rows=c.execute("""SELECT url FROM articles
              WHERE ((url LIKE '%://gossip1.net/%' OR url LIKE '%://www.gossip1.net/%')
                  OR (url LIKE '%://blog.esuteru.com/%' OR url LIKE '%://esuteru.com/%'))
                AND state IN ('ready','retry','failed','pending')
              ORDER BY COALESCE(ready_time,0) DESC, url ASC""").fetchall()
            targets=[];seen=set()
            for r in rows:
                u=r['url']
                if u in seen:continue
                seen.add(u);targets.append(u)
            for i,url in enumerate(targets):
                c.execute("UPDATE articles SET state='retry',attempts=0,retry_at=?,error='v0.1.121 GOSSIP/はちま実コメントfresh再抽出' WHERE url=?",
                          (now+1+i*0.10,url))
            c.execute('INSERT OR REPLACE INTO status VALUES (?,?)',(key,json.dumps(version)))
            return {'requeued':len(targets)}

    def migrate_v0120_targeted_policy(self, version=220):
        """Fresh-rebuild only GOSSIP after protected reply-unit extraction fix."""
        key='v0120_targeted_policy_version'
        now=time.time()
        with self.connect() as c:
            row=c.execute('SELECT value FROM status WHERE key=?',(key,)).fetchone()
            try: current=int(json.loads(row['value'])) if row else 0
            except Exception: current=0
            if current>=version:return {'requeued':0}
            rows=c.execute("""SELECT url FROM articles
              WHERE (url LIKE '%://gossip1.net/%' OR url LIKE '%://www.gossip1.net/%')
                AND state IN ('ready','retry','failed','pending')
              ORDER BY COALESCE(ready_time,0) DESC, url ASC""").fetchall()
            targets=[];seen=set()
            for r in rows:
                u=r['url']
                if u in seen:continue
                seen.add(u);targets.append(u)
            for i,url in enumerate(targets):
                c.execute("UPDATE articles SET state='retry',attempts=0,retry_at=?,error='v0.1.121 GOSSIPレス完全保持fresh再抽出' WHERE url=?",
                          (now+1+i*0.10,url))
            c.execute('INSERT OR REPLACE INTO status VALUES (?,?)',(key,json.dumps(version)))
            return {'requeued':len(targets)}

    def migrate_v0122_targeted_policy(self, version=222):
        """Fresh-rebuild VIPPERな俺 after lite real-comment fallback restoration."""
        key='v0122_targeted_policy_version'
        now=time.time()
        with self.connect() as c:
            row=c.execute('SELECT value FROM status WHERE key=?',(key,)).fetchone()
            try: current=int(json.loads(row['value'])) if row else 0
            except Exception: current=0
            if current>=version:return {'requeued':0}
            rows=c.execute("""SELECT url FROM articles
              WHERE (url LIKE '%://news23vip.livedoor.blog/%'
                     OR url LIKE '%://blog.livedoor.jp/news23vip/%')
                AND state IN ('ready','retry','failed','pending')
              ORDER BY COALESCE(ready_time,0) DESC, url ASC""").fetchall()
            targets=[];seen=set()
            for r in rows:
                u=r['url']
                if u in seen:continue
                seen.add(u);targets.append(u)
            for i,url in enumerate(targets):
                c.execute("UPDATE articles SET state='retry',attempts=0,retry_at=?,error='v0.1.122 VIPPERな俺本文/実コメントfresh再抽出' WHERE url=?",
                          (now+1+i*0.10,url))
            c.execute('INSERT OR REPLACE INTO status VALUES (?,?)',(key,json.dumps(version)))
            return {'requeued':len(targets)}


    def migrate_v0123_targeted_policy(self, version=223):
        """Priority fresh-rebuild VIPPERな俺 after fixing the retry refresh path itself."""
        key='v0123_targeted_policy_version'
        now=time.time()
        with self.connect() as c:
            row=c.execute('SELECT value FROM status WHERE key=?',(key,)).fetchone()
            try: current=int(json.loads(row['value'])) if row else 0
            except Exception: current=0
            if current>=version:return {'requeued':0}
            rows=c.execute("""SELECT url FROM articles
              WHERE (url LIKE '%://news23vip.livedoor.blog/%'
                     OR url LIKE '%://blog.livedoor.jp/news23vip/%')
                AND state IN ('ready','retry','failed','pending')
              ORDER BY COALESCE(ready_time,0) DESC, url ASC""").fetchall()
            targets=[];seen=set()
            for r in rows:
                u=r['url']
                if u in seen:continue
                seen.add(u);targets.append(u)
            for i,url in enumerate(targets):
                c.execute("UPDATE articles SET state='retry',attempts=0,retry_at=?,error='優先再抽出:v0.1.123 VIPPERな俺fresh本文/実コメント' WHERE url=?",
                          (now+1+i*0.05,url))
            c.execute('INSERT OR REPLACE INTO status VALUES (?,?)',(key,json.dumps(version)))
            return {'requeued':len(targets)}



    def migrate_v0130_targeted_policy(self, version=230):
        """Fresh-rebuild only Esuteru after full pagination + fresh-origin comment fix."""
        key='v0130_targeted_policy_version'
        now=time.time()
        with self.connect() as c:
            row=c.execute('SELECT value FROM status WHERE key=?',(key,)).fetchone()
            try: current=int(json.loads(row['value'])) if row else 0
            except Exception: current=0
            if current>=version:return {'requeued':0}
            rows=c.execute("""SELECT url FROM articles
              WHERE (url LIKE '%://blog.esuteru.com/%' OR url LIKE '%://esuteru.com/%')
                AND state IN ('ready','retry','failed','pending')
              ORDER BY COALESCE(ready_time,0) DESC, url ASC""").fetchall()
            targets=[];seen=set()
            for r in rows:
                u=r['url']
                if u in seen:continue
                seen.add(u);targets.append(u)
            for i,url in enumerate(targets):
                c.execute("UPDATE articles SET state='retry',attempts=0,retry_at=?,error='優先再抽出:v0.1.130 はちま全コメントfresh再抽出' WHERE url=?",
                          (now+1+i*0.08,url))
            c.execute('INSERT OR REPLACE INTO status VALUES (?,?)',(key,json.dumps(version)))
            return {'requeued':len(targets)}



    def migrate_v0131_targeted_policy(self, version=231):
        """Fresh-rebuild only Esuteru after full pagination + fresh-origin comment fix."""
        key='v0131_targeted_policy_version'
        now=time.time()
        with self.connect() as c:
            row=c.execute('SELECT value FROM status WHERE key=?',(key,)).fetchone()
            try: current=int(json.loads(row['value'])) if row else 0
            except Exception: current=0
            if current>=version:return {'requeued':0}
            rows=c.execute("""SELECT url FROM articles
              WHERE (url LIKE '%://blog.esuteru.com/%' OR url LIKE '%://esuteru.com/%')
                AND state IN ('ready','retry','failed','pending')
              ORDER BY COALESCE(ready_time,0) DESC, url ASC""").fetchall()
            targets=[];seen=set()
            for r in rows:
                u=r['url']
                if u in seen:continue
                seen.add(u);targets.append(u)
            for i,url in enumerate(targets):
                c.execute("UPDATE articles SET state='retry',attempts=0,retry_at=?,error='優先再抽出:v0.1.131 はちまコメント取得再検証（curl fallback）' WHERE url=?",
                          (now+1+i*0.08,url))
            c.execute('INSERT OR REPLACE INTO status VALUES (?,?)',(key,json.dumps(version)))
            return {'requeued':len(targets)}



    def migrate_v0133_targeted_policy(self, version=233):
        """Fresh-rebuild only Esuteru after protecting saved comment sections from snapshot cleanup."""
        key='v0133_targeted_policy_version'
        now=time.time()
        with self.connect() as c:
            row=c.execute('SELECT value FROM status WHERE key=?',(key,)).fetchone()
            try: current=int(json.loads(row['value'])) if row else 0
            except Exception: current=0
            if current>=version:return {'requeued':0}
            rows=c.execute("""SELECT url FROM articles
              WHERE (url LIKE '%://blog.esuteru.com/%' OR url LIKE '%://esuteru.com/%')
                AND state IN ('ready','retry','failed','pending')
              ORDER BY COALESCE(ready_time,0) DESC, url ASC""").fetchall()
            targets=[];seen=set()
            for r in rows:
                u=r['url']
                if u in seen:continue
                seen.add(u);targets.append(u)
            for i,url in enumerate(targets):
                c.execute("UPDATE articles SET state='retry',attempts=0,retry_at=?,error='優先再抽出:v0.1.133 はちまコメント保存保護' WHERE url=?",
                          (now+1+i*0.08,url))
            c.execute('INSERT OR REPLACE INTO status VALUES (?,?)',(key,json.dumps(version)))
            return {'requeued':len(targets)}


    def migrate_v0134_targeted_policy(self, version=234):
        """Fresh-rebuild Esuteru after fixing preparation proxy referer/force/curl fallback."""
        key='v0134_targeted_policy_version'
        now=time.time()
        with self.connect() as c:
            row=c.execute('SELECT value FROM status WHERE key=?',(key,)).fetchone()
            try: current=int(json.loads(row['value'])) if row else 0
            except Exception: current=0
            if current>=version:return {'requeued':0}
            rows=c.execute("""SELECT url FROM articles
              WHERE (url LIKE '%://blog.esuteru.com/%' OR url LIKE '%://esuteru.com/%')
                AND state IN ('ready','retry','failed','pending')
              ORDER BY COALESCE(ready_time,0) DESC, url ASC""").fetchall()
            targets=[];seen=set()
            for r in rows:
                u=r['url']
                if u in seen:continue
                seen.add(u);targets.append(u)
            for i,url in enumerate(targets):
                c.execute("UPDATE articles SET state='retry',attempts=0,retry_at=?,error='優先再抽出:v0.1.135 はちま準備proxy修正' WHERE url=?",
                          (now+1+i*0.08,url))
            c.execute('INSERT OR REPLACE INTO status VALUES (?,?)',(key,json.dumps(version)))
            return {'requeued':len(targets)}


    def migrate_v0138_targeted_policy(self, version=238):
        """Fresh-rebuild Esuteru so structured comment records are persisted for display."""
        key='v0138_targeted_policy_version'
        now=time.time()
        with self.connect() as c:
            row=c.execute('SELECT value FROM status WHERE key=?',(key,)).fetchone()
            try: current=int(json.loads(row['value'])) if row else 0
            except Exception: current=0
            if current>=version:return {'requeued':0}
            rows=c.execute("""SELECT url FROM articles
              WHERE (url LIKE '%://blog.esuteru.com/%' OR url LIKE '%://esuteru.com/%')
                AND state IN ('ready','retry','failed','pending')
              ORDER BY COALESCE(ready_time,0) DESC, url ASC""").fetchall()
            targets=[];seen=set()
            for r in rows:
                u=r['url']
                if u in seen:continue
                seen.add(u);targets.append(u)
            for i,url in enumerate(targets):
                c.execute("UPDATE articles SET state='retry',attempts=0,retry_at=?,error='優先再抽出:v0.1.138 はちまコメント構造データ化' WHERE url=?",
                          (now+1+i*0.08,url))
            c.execute('INSERT OR REPLACE INTO status VALUES (?,?)',(key,json.dumps(version)))
            return {'requeued':len(targets)}


    def migrate_v0139_targeted_policy(self, version=239):
        """Fresh-rebuild Alfalfalfa after supporting standalone-number reply DOM."""
        key='v0139_targeted_policy_version'
        now=time.time()
        with self.connect() as c:
            row=c.execute('SELECT value FROM status WHERE key=?',(key,)).fetchone()
            try: current=int(json.loads(row['value'])) if row else 0
            except Exception: current=0
            if current>=version:return {'requeued':0}
            rows=c.execute("""SELECT url FROM articles
              WHERE (url LIKE '%://alfalfalfa.com/%' OR url LIKE '%://www.alfalfalfa.com/%')
                AND state IN ('ready','retry','failed','pending')
              ORDER BY COALESCE(ready_time,0) DESC, url ASC""").fetchall()
            targets=[];seen=set()
            for r in rows:
                u=r['url']
                if u in seen:continue
                seen.add(u);targets.append(u)
            for i,url in enumerate(targets):
                c.execute("UPDATE articles SET state='retry',attempts=0,retry_at=?,error='優先再抽出:v0.1.139 アルファルファ新DOM本文復元' WHERE url=?",
                          (now+1+i*0.08,url))
            c.execute('INSERT OR REPLACE INTO status VALUES (?,?)',(key,json.dumps(version)))
            return {'requeued':len(targets)}


    def migrate_v0140_targeted_policy(self, version=240):
        """Rebuild Alfalfalfa after final/display standalone-number protection."""
        key='v0140_targeted_policy_version'
        now=time.time()
        with self.connect() as c:
            row=c.execute('SELECT value FROM status WHERE key=?',(key,)).fetchone()
            try: current=int(json.loads(row['value'])) if row else 0
            except Exception: current=0
            if current>=version:return {'requeued':0}
            rows=c.execute("""SELECT url FROM articles
              WHERE (url LIKE '%://alfalfalfa.com/%' OR url LIKE '%://www.alfalfalfa.com/%')
                AND state IN ('ready','retry','failed','pending')
              ORDER BY COALESCE(ready_time,0) DESC, url ASC""").fetchall()
            targets=[];seen=set()
            for r in rows:
                u=r['url']
                if u in seen:continue
                seen.add(u);targets.append(u)
            for i,url in enumerate(targets):
                c.execute("UPDATE articles SET state='retry',attempts=0,retry_at=?,error='優先再抽出:v0.1.141 アルファルファ表示保護' WHERE url=?",
                          (now+1+i*0.08,url))
            c.execute('INSERT OR REPLACE INTO status VALUES (?,?)',(key,json.dumps(version)))
            return {'requeued':len(targets)}


    def migrate_v0180_heartlog_gif_policy(self, version=283):
        """Rebuild HeartLog snapshots so GIFs linked from static JPG thumbnails become prepared GIFs."""
        key='v0180_heartlog_gif_policy_version'
        now=time.time()
        with self.connect() as c:
            row=c.execute('SELECT value FROM status WHERE key=?',(key,)).fetchone()
            try: current=int(json.loads(row['value'])) if row else 0
            except Exception: current=0
            if current>=version:return {'requeued':0}
            rows=c.execute("""SELECT url FROM articles
              WHERE (url LIKE 'http://blog.livedoor.jp/love120331/%'
                     OR url LIKE 'https://blog.livedoor.jp/love120331/%')
                AND state IN ('ready','retry','failed','pending','retired')
              ORDER BY COALESCE(ready_time,0) DESC, url ASC""").fetchall()
            targets=[];seen=set()
            for r in rows:
                u=r['url']
                if u in seen:continue
                seen.add(u);targets.append(u)
            for i,url in enumerate(targets):
                c.execute("UPDATE articles SET state='retry',attempts=0,retry_at=?,error='優先再抽出:v0.1.183 はーとログGIF完全再構築' WHERE url=?",
                          (now+1+i*0.12,url))
            c.execute('INSERT OR REPLACE INTO status VALUES (?,?)',(key,json.dumps(version)))
            return {'requeued':len(targets)}


    def migrate_v0192_esuteru_clean_fix(self, version=292):
        """Requeue Esuteru articles stopped by the prepare_snapshot clean() scope bug fixed in v0.1.209."""
        key='v0192_esuteru_clean_fix_version'
        now=time.time()
        with self.connect() as c:
            row=c.execute('SELECT value FROM status WHERE key=?',(key,)).fetchone()
            try: current=int(json.loads(row['value'])) if row else 0
            except Exception: current=0
            if current>=version:return {'requeued':0}
            rows=c.execute("""SELECT url FROM articles
              WHERE state='failed'
                AND error LIKE '%ReferenceError: clean is not defined%'
                AND (url LIKE 'http://blog.esuteru.com/%' OR url LIKE 'https://blog.esuteru.com/%')
              ORDER BY retry_at ASC,url ASC""").fetchall()
            for i,r in enumerate(rows):
                c.execute("UPDATE articles SET state='retry',attempts=0,retry_at=?,error='v0.1.209 はちま clean定義漏れ修正後の再準備' WHERE url=?",
                          (now+1+i*0.20,r['url']))
            c.execute('INSERT OR REPLACE INTO status VALUES (?,?)',(key,json.dumps(version)))
            return {'requeued':len(rows)}


    def audit(self):
        with self.connect() as c:
            rows=c.execute("SELECT url,body_file,assets,revision,thumb,item FROM articles WHERE state='ready' OR "
                           "(state IN ('retry','preparing') AND body_file IS NOT NULL AND schema_version>=?)",
                           (VIEW_SCHEMA_MIN,)).fetchall()
            sizes={r['path']:r['size'] for r in c.execute('SELECT path,size FROM asset_files')}
        for row in rows:
            try:
                assets=self._published_assets(row)
                self._published_item(row)
                if row['body_file'] not in self._body_names(row['url']):
                    raise ValueError('invalid body file')
                broken=not _nonempty_file(self.bodies/row['body_file'])
                for public in assets:
                    self._asset_size(public,sizes.get(public))
            except (OSError,ValueError,TypeError,json.JSONDecodeError):
                broken=True
            if broken:
                self.fail(row['url'],'完成キャッシュの欠損またはメタデータ破損を検出・再準備中',
                          observed=(row['body_file'],row['revision']),observed_item=row['item'])

    def initial_progress(self):
        # Read status/counts from one SQLite snapshot.  Older builds opened the
        # database four times for a single status response, which added lock churn
        # and could mix counts from slightly different moments.
        now=time.time()
        with self.connect() as c:
            c.execute('BEGIN')
            status={}
            for r in c.execute('SELECT key,value FROM status'):
                try: status[r['key']]=json.loads(r['value'])
                except Exception: continue
            urls=status.pop('initial_urls',[])
            if not isinstance(urls,list):urls=[]
            completed_raw=status.pop('initial_completed',[])
            completed_set=set(completed_raw if isinstance(completed_raw,list) else [])
            completed=sum(u in completed_set for u in urls)
            ready_count=int(c.execute("""SELECT COUNT(*) FROM articles
              WHERE schema_version>=? AND body_file IS NOT NULL AND ready_time IS NOT NULL
                AND state IN ('ready','retry','preparing')""",(VIEW_SCHEMA_MIN,)).fetchone()[0] or 0)
            standby_count=int(c.execute("""SELECT COUNT(*) FROM articles
              WHERE schema_version>=? AND body_file IS NOT NULL AND ready_time IS NOT NULL
                AND release_time<=0 AND state IN ('ready','retry','preparing')""",(VIEW_SCHEMA_MIN,)).fetchone()[0] or 0)
            state_counts={r['state']:int(r['n'] or 0) for r in c.execute('SELECT state,COUNT(*) n FROM articles GROUP BY state')}
            qrow=c.execute("""SELECT
              SUM(CASE WHEN state='pending' THEN 1 ELSE 0 END) pending,
              SUM(CASE WHEN state='retry' AND retry_at<=? THEN 1 ELSE 0 END) retry_due,
              SUM(CASE WHEN state='retry' AND retry_at<=? AND (error='表示品質チェックによる優先再抽出' OR error LIKE '優先再抽出:%') THEN 1 ELSE 0 END) priority_due,
              SUM(CASE WHEN state='retry' THEN 1 ELSE 0 END) retry_total,
              SUM(CASE WHEN state='preparing' THEN 1 ELSE 0 END) preparing,
              (SELECT COUNT(*) FROM articles WHERE state='failed' AND retry_at>=?) failed
              FROM articles WHERE state IN ('pending','retry','preparing')""",(now,now,now-86400)).fetchone()
            q={k:int(qrow[k] or 0) for k in ('pending','retry_due','priority_due','retry_total','preparing','failed')}
            cutoff=self._buffer_cutoff(c)
            if cutoff is None:
                buffer_count=0
                newest_release=0.0
            else:
                buffer_row=c.execute("""SELECT COUNT(*) n,COALESCE(MAX(release_time),0) latest
                  FROM articles WHERE schema_version>=? AND body_file IS NOT NULL AND ready_time IS NOT NULL
                    AND release_time>? AND state IN ('ready','retry','preparing')""",
                    (VIEW_SCHEMA_MIN,cutoff)).fetchone()
                buffer_count=int(buffer_row['n'] or 0)
                newest_release=float(buffer_row['latest'] or 0.0)
            releasable_standby=int(c.execute("""SELECT COUNT(*) FROM articles
              WHERE schema_version>=? AND body_file IS NOT NULL AND ready_time IS NOT NULL
                AND release_time<=0 AND state='ready'""",
                (VIEW_SCHEMA_MIN,)).fetchone()[0] or 0)
        normal = ready_count >= MAX_BODY_CACHE or (urls and completed==len(urls))
        counts=dict(state_counts)
        counts['retry_total']=q['retry_total']
        counts['retry_due']=q['retry_due']
        counts['priority_due']=q['priority_due']
        counts['retry_waiting']=max(0,q['retry_total']-q['retry_due'])
        counts['pending']=q['pending']
        counts['preparing']=q['preparing']
        counts['failed']=q['failed']
        status['counts']=counts
        released_count=max(0,ready_count-standby_count)
        committed_count=max(0,min(MAX_BODY_CACHE,released_count-buffer_count))
        return dict(status, initial_total=min(MAX_BODY_CACHE,len(urls)),
                    initial_ready=min(MAX_BODY_CACHE,max(completed,committed_count)),
                    active_ready=committed_count, new_buffer=min(MAX_NEW_BUFFER,buffer_count),
                    new_buffer_cutoff=float(cutoff or 0),
                    latest_new_release_time=newest_release,
                    standby_ready=releasable_standby,
                    standby_held=standby_count,
                    retained_total=committed_count+min(MAX_NEW_BUFFER,buffer_count)+standby_count,
                    phase='normal' if normal else 'building')

    def asset_bytes(self):
        with self.connect() as c:
            return c.execute('SELECT COALESCE(SUM(size),0) FROM asset_files').fetchone()[0]

    def queue_stats(self):
        now=time.time()
        with self.connect() as c:
            row=c.execute("""SELECT
              SUM(CASE WHEN state='pending' THEN 1 ELSE 0 END) pending,
              SUM(CASE WHEN state='retry' AND retry_at<=? THEN 1 ELSE 0 END) retry_due,
              SUM(CASE WHEN state='retry' AND retry_at<=? AND (error='表示品質チェックによる優先再抽出' OR error LIKE '優先再抽出:%') THEN 1 ELSE 0 END) priority_due,
              SUM(CASE WHEN state='retry' THEN 1 ELSE 0 END) retry_total,
              SUM(CASE WHEN state='preparing' THEN 1 ELSE 0 END) preparing,
              (SELECT COUNT(*) FROM articles WHERE state='failed' AND retry_at>=?) failed
              FROM articles WHERE state IN ('pending','retry','preparing')""",(now,now,now-86400)).fetchone()
        return {k:int(row[k] or 0) for k in ('pending','retry_due','priority_due','retry_total','preparing','failed')}

    def maintain(self):
        """Keep the newest publications and garbage-collect only truly unowned assets.

        Assets are protected by published/rebuilding snapshots and by short-lived preparation
        claims. This prevents a cleanup pass from deleting a shared image while another article
        is still being rebuilt.
        """
        now=time.time()
        claim_ttl=2*3600
        # Enumerate variants once, outside the SQLite writer lock.
        variants={}
        for child in self.mobile.iterdir():
            if re.fullmatch(r'[a-f0-9]{64}_w.*_q.*[.](webp|orig)',child.name):
                variants.setdefault(child.name[:64],[]).append(child)
        with self.connect() as c:
            c.execute('BEGIN IMMEDIATE')
            c.execute('DELETE FROM asset_claims WHERE touched<?',(now-claim_ttl,))
            self._refill_duplicates(c)
            cutoff=self._buffer_cutoff(c)
            target_row=c.execute("SELECT value FROM status WHERE key='standby_target'").fetchone()
            try:standby_target=self._clamp_standby_target(json.loads(target_row['value'])) if target_row else DEFAULT_STANDBY
            except Exception:standby_target=DEFAULT_STANDBY
            if cutoff is None:
                keep_urls={r['url'] for r in c.execute("SELECT url FROM articles WHERE state='ready' AND release_time>0 ORDER BY release_time DESC LIMIT ?",(MAX_BODY_CACHE,))}
            else:
                # Never allow more than 500 released-but-unconsumed rows. Migration/races
                # demote older excess rows back into hidden standby instead of deleting them.
                excess=c.execute("""SELECT url FROM articles WHERE state='ready' AND release_time>?
                                    ORDER BY release_time DESC,url LIMIT -1 OFFSET ?""",(cutoff,MAX_NEW_BUFFER)).fetchall()
                if excess:
                    c.executemany("UPDATE articles SET release_time=0 WHERE url=?",[(r['url'],) for r in excess])
                keep_urls={r['url'] for r in c.execute("SELECT url FROM articles WHERE state='ready' AND release_time>0 AND release_time<=? ORDER BY release_time DESC LIMIT ?",(cutoff,MAX_BODY_CACHE))}
                keep_urls.update(r['url'] for r in c.execute("SELECT url FROM articles WHERE state='ready' AND release_time>? ORDER BY release_time DESC LIMIT ?",(cutoff,MAX_NEW_BUFFER)))
                keep_urls.update(r['url'] for r in c.execute("SELECT url FROM articles WHERE state='ready' AND release_time<=0 ORDER BY source_time DESC,ready_time DESC LIMIT ?",(standby_target,)))
            rows=c.execute("SELECT url,body_file FROM articles WHERE state='ready'").fetchall()
            retired=[r for r in rows if r['url'] not in keep_urls]
            for row in retired:
                c.execute("UPDATE articles SET state='retired' WHERE url=?",(row['url'],))
            expired=c.execute("SELECT * FROM articles WHERE state='retired' AND view_until<=? AND url NOT IN (SELECT url FROM article_owners)",(now,)).fetchall()

            candidates=set()
            retired_files={}
            for row in expired:
                self._forget_story(c, row['url'])
                candidates.update(json.loads(row['assets'] or '[]'))
                if row['body_file'] in self._body_names(row['url']):
                    stamp=self._body_stamp(row['body_file'])
                    if stamp:
                        retired_files[row['body_file']]=stamp
                        c.execute('INSERT OR REPLACE INTO superseded_bodies VALUES (?,?,?)',
                                  (row['body_file'],stamp,now))
                c.execute('INSERT OR IGNORE INTO raw_gc VALUES (?)',(row['url'],))
                c.execute("UPDATE articles SET state='evicted',body_file=NULL,assets=NULL WHERE url=?",(row['url'],))
            if expired:
                # A failed retirement must leave its images and GIFs intact.
                # After committing, reacquire the lock and recompute owners.
                c.commit()
                c.execute('BEGIN IMMEDIATE')
            keep=set()
            for row in c.execute("SELECT assets FROM articles WHERE state IN ('ready','retry','preparing','retired')"):
                keep.update(json.loads(row['assets'] or '[]'))
            keep.update(r['path'] for r in c.execute('SELECT path FROM asset_claims WHERE touched>=?',(now-claim_ttl,)))

            # Failed/abandoned preparations can leave assets with no article owner. Reclaim them
            # once they are no longer claimed. This prevents the media cap from filling forever.
            all_assets={r['path'] for r in c.execute('SELECT path FROM asset_files')}
            candidates.update(all_assets-keep)
            # Remaining files stay registered for the next maintenance pass.
            deadline=time.monotonic()+1.5
            for public in sorted(candidates-keep):
                if time.monotonic()>=deadline:break
                try:path=self.asset_path(public)
                except ValueError:continue
                source_hash=path.name.split('.',1)[0]
                # Leave the registered paths visible to the next sweep on
                # failure. A new owner may claim the same image meanwhile.
                try:
                    if path.is_symlink():
                        continue
                    for derived in variants.get(source_hash,()):
                        if not derived.is_symlink():
                            derived.unlink(missing_ok=True)
                    path.unlink(missing_ok=True)
                except OSError:
                    continue
                for source in c.execute('SELECT url FROM asset_sources WHERE path=?',(public,)).fetchall():
                    if not source['url'].startswith(('data:','inline-sha256:')):
                        c.execute('INSERT OR IGNORE INTO raw_gc VALUES (?)',(source['url'],))
                c.execute('DELETE FROM asset_sources WHERE path=?',(public,))
                c.execute('DELETE FROM asset_files WHERE path=?',(public,))

            protected={r['url'] for r in c.execute("SELECT url FROM articles WHERE state IN ('ready','retry','preparing') OR (state='retired' AND (view_until>? OR url IN (SELECT url FROM article_owners)))",(now,))}
            # Only queued raw URLs need checking. Probe by primary key.
            protected.update(r['url'] for r in c.execute(
                'SELECT g.url,s.path FROM raw_gc g CROSS JOIN asset_sources s ON s.url=g.url')
                if r['path'] in keep)
            gc_urls = [r['url'] for r in c.execute('SELECT url FROM raw_gc') if r['url'] not in protected]

            # Only committed, still unowned files of the recorded generation.
            replaced=dict(c.execute('SELECT name, stamp FROM superseded_bodies WHERE collect_after<=? ORDER BY collect_after LIMIT 64',(now,)))
            # Newly expired rows keep their existing same-pass cleanup.
            # The batch cap applies only to the delayed or retry backlog.
            replaced.update(retired_files)
            self._discard_replaced(c, replaced)
        return gc_urls

    def maintain_if_due(self, min_interval=30.0):
        """Run expensive ownership GC at most once per interval in this process."""
        interval=max(0.0,float(min_interval or 0))
        with self._maintain_lock:
            now=time.monotonic()
            if self._maintain_last and now-self._maintain_last < interval:
                return []
            # Both the viewer and the preparation service run this GC.
            # Their systemd units restart on failure. Closing the stuck process
            # releases its SQLite writer and rolls back uncommitted changes.
            def stalled():
                print('maintenance stalled: restarting service',flush=True)
                os._exit(75)
            watchdog=threading.Timer(180,stalled)
            watchdog.daemon=True
            watchdog.start()
            try:
                result=self.maintain()
            finally:
                watchdog.cancel()
            self._maintain_last=time.monotonic()
            return result

    def reserve_asset_capacity(self, additional_bytes, max_bytes, turnover_reserve_bytes=0):
        """Reserve media bytes atomically across preparation threads/processes.

        The newest article may temporarily use a bounded turnover reserve so the retained 500
        completed bodies do not have to be destroyed before a replacement is safely published.
        """
        additional=max(0,int(additional_bytes or 0))
        limit=max(0,int(max_bytes or 0))
        reserve=max(0,int(turnover_reserve_bytes or 0))
        token=uuid.uuid4().hex
        self.maintain_if_due(30.0)
        now=time.time()
        with self.connect() as c:
            c.execute('BEGIN IMMEDIATE')
            c.execute('DELETE FROM capacity_reservations WHERE touched<?',(now-900,))
            used=int(c.execute('SELECT COALESCE(SUM(size),0) FROM asset_files').fetchone()[0] or 0)
            pending=int(c.execute('SELECT COALESCE(SUM(bytes),0) FROM capacity_reservations').fetchone()[0] or 0)
            if limit and used+pending+additional > limit+reserve:
                return None
            c.execute('INSERT INTO capacity_reservations(token,bytes,touched) VALUES (?,?,?)',(token,additional,now))
        return token

    def release_asset_capacity(self, token):
        if not token:return
        with self.connect() as c:c.execute('DELETE FROM capacity_reservations WHERE token=?',(str(token),))

    def capacity_reserved_bytes(self):
        with self.connect() as c:
            c.execute('DELETE FROM capacity_reservations WHERE touched<?',(time.time()-900,))
            return int(c.execute('SELECT COALESCE(SUM(bytes),0) FROM capacity_reservations').fetchone()[0] or 0)

    def acknowledge_raw_gc(self,urls):
        with self.connect() as c:
            c.executemany('DELETE FROM raw_gc WHERE url=?',[(u,) for u in urls])
