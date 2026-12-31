"""Fixed, synthetic articles only. No sockets, user stores or automatic release."""
from contextlib import redirect_stdout
import hashlib
import io
import json
from pathlib import Path
from unittest.mock import patch
import tempfile
import time
import unittest

import ready_store as store

TITLE = '【画像】中央図書館の週末の特別展示、初日の様子'
PROSE = [
    '川の近くにある市立図書館で週末の特別展示が始まりました。',
    '古い写真と一緒に展示された路面電車の模型が印象に残った。',
    '受付で借りた案内地図に沿って、隣の建物の中庭も訪ねました。',
    '夜間に点灯される天文台の見学は別の日に申し込むそうです。',
    '午前中は親子連れが多く、昼過ぎには学生の姿も増えたようです。',
    '休憩場所の脇には、草花の名前を説明する小さな札がありました。',
    '古い校舎を再現した部屋では、当時の教科書を手に取れたよ。',
    '階段を上がると湖が見える大きな窓と椅子が置かれています。',
    '新しい調査報告の冊子は、帰り際に資料室でもらえました。',
    '来月の企画展は地元の水辺に集まる渡り鳥がテーマとのこと。'
]


def story(lines=PROSE):
    return ''.join('<p>'+line+'</p>' for line in lines)


class ArticleQuality(unittest.TestCase):
    def setUp(self):
        temp=tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.db=store.ReadyStore(temp.name)
        self.a='https://a.example/archives/100.html'
        self.b='https://b.example/articles/200.html'
        self.c='https://c.example/333/'
        self.now=time.time()*1000
        self.log=redirect_stdout(io.StringIO())
        self.log.__enter__()
        self.addCleanup(self.log.__exit__,None,None,None)

    def item(self,u,t=TITLE,i=0):
        return dict(link=u,title=t,timestamp=self.now-i,source=u.split('/')[2])

    def queue(self,*urls):
        return self.db.discover([self.item(u,i=i) for i,u in enumerate(urls)],authoritative=False)

    def publish(self,url,body=None,title=TITLE,pics=0,**extra):
        paths=[self.db.save_asset(('image '+str(i)).encode(),'image/png',article=url)['path'] for i in range(pics+1)]
        markup=(story() if body is None else body)+''.join('<img src="'+f+'">' for f in paths[1:])
        snap=dict(title=title,html=markup,assets=paths,thumb=paths[0],complete=True,schema=store.SCHEMA)
        return self.db.publish(url,dict(snap,**extra))

    def row(self,u):
        with self.db.connect() as c:
            return dict(c.execute('SELECT * FROM articles WHERE url=?',(u,)).fetchone())

    def test_corrupt_title_is_not_a_successful_article(self):
        self.queue(self.a)
        with self.assertRaisesRegex(ValueError,'文字化け'):
            self.publish(self.a,title='���読めない����')
        self.assertEqual(self.db.completed_count(),0)

    def test_bad_repair_does_not_replace_a_verified_body_or_its_revision(self):
        self.queue(self.a)
        self.publish(self.a)
        previous=self.row(self.a)['revision']
        with self.assertRaisesRegex(ValueError,'文字化け'):
            self.publish(self.a,body='<div>'+'&#65533;原&#65533;'*12+'</div>')
        self.assertEqual(self.row(self.a)['revision'],previous)
        self.assertEqual(self.db.article(self.a)['html'],story())

    def test_replacement_character_in_explanation_and_metadata_are_not_encoding_failure(self):
        self.queue(self.a)
        body='<div data-label="������������">文字化けの記号「�」について解説します。</div>'
        self.publish(self.a,body,title='「�」の使い方')
        self.assertEqual(self.db.article(self.a)['html'],body)

    def test_rotating_listing_cannot_expire_a_recent_rss_omission(self):
        self.db.discover([dict(self.item(self.a),listing=True), self.item(self.b)])
        self.db.discover([self.item(self.c)],authoritative=True)
        self.assertEqual(self.row(self.a)['state'],'pending')
        self.assertEqual(self.row(self.b)['state'],'evicted')
        with patch('ready_store.time.time',return_value=self.now/1000+7*86400+1):
            self.db.discover([self.item(self.c)],authoritative=True)
        self.assertEqual(self.row(self.a)['state'],'evicted')

    def test_identical_title_different_story_kept_at_both_gates(self):
        self.queue(self.a,self.b)
        self.assertEqual(self.db.next_job()['link'],self.a)
        self.publish(self.a)
        self.assertEqual(self.db.next_job()['link'],self.b)
        self.publish(self.b,'<p>同じ名前でも、こちらは気象観測についての新しいお知らせです。</p>')
        self.queue(self.c)
        self.assertEqual(self.db.next_job()['link'],self.c)
        self.assertEqual(self.db.completed_count(),2)

    def test_normalized_title_needs_actual_content(self):
        self.queue(self.a,self.b)
        self.publish(self.a)
        other='中央図書館の週末の特別展示! 初日の様子'
        self.assertIsNone(self.publish(self.b,story().replace('。','！'),title=other))
        self.assertEqual(self.db.completed_count(),1)
        self.assertEqual(self.row(self.b)['state'],'evicted')
        self.assertIsNone(self.db.next_job())

    def test_reprint_with_unrelated_headline_and_more_photos_inherits_slot(self):
        self.queue(self.a,self.b)
        first=self.publish(self.a)
        self.db.mark_shared_reads([self.a])
        self.assertEqual(self.publish(self.b,title='文化施設の展覧会を歩いた記録',pics=3),first)
        self.assertEqual(self.db.completed_count(),1)
        self.assertEqual(self.row(self.b)['state'],'ready')
        self.assertEqual(self.row(self.a)['state'],'retired')
        self.assertEqual(self.row(self.a)['release_time'],self.row(self.b)['release_time'])
        with self.db.connect() as c:
            self.assertEqual(c.execute('SELECT COUNT(*) FROM shared_reads').fetchone()[0],2)
        self.db.maintain()
        self.assertEqual(self.db.article(self.a)['html'],story())

    def test_reordered_forum_posts_still_match_and_richer_wins(self):
        self.queue(self.a,self.b)
        self.publish(self.a)
        text=story(list(reversed(PROSE))+['終点から公園の小道を通ると、途中で地元の菓子屋にも寄れたそうです。'])
        self.publish(self.b,body=text)
        self.assertEqual(self.db.completed_count(),1)
        self.assertEqual(self.db.article(self.b)['html'],text)

    def test_shared_opening_does_not_erase_followup(self):
        self.queue(self.a,self.b)
        self.publish(self.a)
        unique=['この展覧会の開催時間について別の記録がありました。',
                '子供向けの無料ガイドは七月まで募集が続きます。',
                '図書館の貸し出しカードは隣の町でも利用できます。',
                'なお展示室での写真撮影は禁止との案内が出ました。',
                '館内の飲食は専用ラウンジだけに限られています。']
        self.publish(self.b,story(PROSE[:4]+unique))
        self.assertEqual(self.db.completed_count(),2)

    def test_numbers_negation_and_conflicting_assets_stay_separate(self):
        self.queue(self.a,self.b,self.c)
        self.publish(self.a,title='図書館で週末の特別展示を開催 2025')
        self.publish(self.b,title='図書館で週末の特別展示を開催 2026')
        self.publish(self.c,title='図書館で週末の特別展示を開催しない')
        self.assertEqual(self.db.completed_count(),3)

    def test_blog_pagination_is_not_a_story_or_a_wordpress_permalink(self):
        listing='https://rabitsokuhou.2chblog.jp/?p=2'
        alias='https://www.negisoku.com/?utm_source=blog&p=4'
        story='https://www.negisoku.com/archives/123.html?p=4'
        wordpress='https://example.net/?p=2'
        comments='https://blog.esuteru.com/lite/archives/123/comments/1823708/?p=2'
        self.queue(listing,alias,story,wordpress,comments)
        with self.assertRaisesRegex(ValueError,'記事一覧'):
            self.publish(story,original_url=comments)
        with self.db.connect() as c:
            urls={r[0] for r in c.execute('SELECT url FROM articles')}
        self.assertEqual(urls,{story,wordpress})
        with self.assertRaisesRegex(ValueError,'記事一覧'):
            self.publish(story,original_url=listing)
        self.publish(wordpress)
        self.assertEqual(self.db.completed_count(),1)

    def test_url_alias_and_meaningful_query(self):
        alt=self.a.replace('https://','http://www.')+'?utm_medium=test&gclid=x#fragment'
        other=self.a+'?id=12'
        self.queue(self.a,alt,other)
        self.publish(self.a,'<p>単独の記事。</p>')
        self.assertIsNone(self.publish(alt,'<p>単独の記事。</p>'))
        self.publish(other,'<p>単独の記事。</p>')
        self.assertEqual(self.db.completed_count(),2)

    def test_verified_pickup_target_is_one_publication(self):
        target='https://alfalfalfa.com/articles/1234.html'
        wrapper='https://alfalfalfa.com/articles/8910.html'
        self.queue(target,wrapper)
        self.publish(target,'<p>誌面について</p>')
        self.assertIsNone(self.publish(wrapper,'<p>誌面について</p>',original_url=target,quality={'reader_comments':0}))
        self.assertEqual(self.db.completed_count(),1)

    def test_failed_landing_is_not_an_article_alias(self):
        self.queue(self.a,self.b)
        for i,u in enumerate((self.a,self.b)):
            self.publish(u,story(PROSE[i:i+1]),original_url='https://alfalfalfa.com/',quality={'reader_comments':0})
        self.assertEqual(self.db.completed_count(),2)

    @staticmethod
    def replies(day,texts):
        return ''.join(f'<div data-reader-head="{i}">{i}: 読者 2026/12/{day} 07:{i:02}:30.01</div>'
                       f'<div data-reader-post="{i}">{body}</div>' for i,body in enumerate(texts,1))

    def test_original_thread_with_identical_post_sequence_and_new_headline(self):
        self.queue(self.a,self.b)
        q={'reader_comments':0,'forum_ref':'ch/example/1730000000'}
        raw=self.replies(24,PROSE*2).replace('2026/12/24 ','')
        self.publish(self.a,raw,title='年末の散歩その11',quality=q)
        self.assertIsNone(self.publish(self.b,raw,title='初見の別見出し 第12回',quality=q))
        self.assertEqual(self.db.completed_count(),1)

    def picture_story(self,url,indices,quality=84,*,day=24,no_thread=False,extra=0):
        from PIL import Image
        pictures=[]
        for k in indices:
            image=Image.new('RGB',(144,108))
            # Smooth gradients vary in both axes. The same photograph is
            # encoded with distinct JPEG quality settings by each editor.
            image.putdata([((x+k*47)%256,(2*y+k*61)%256,(x+y+k*29)%256)
                           for y in range(108) for x in range(144)])
            stream=io.BytesIO()
            image.save(stream,format='JPEG',quality=quality)
            pictures.append(self.db.save_asset(stream.getvalue(),'image/jpeg',article=url)['path'])
        texts=[str(i)+t for i,t in enumerate(PROSE*2)]+[f'追加の情報があります。{i}' for i in range(extra)]
        markup=self.replies(day,texts)+''.join('<img src="'+k+'">' for k in pictures)
        q={'reader_comments':0}
        if not no_thread:
            q['forum_ref']='ch/example/1730000000'
        return dict(title='同じ特集の写真と感想',html=markup,assets=pictures,thumb=pictures[0],
                    complete=True,schema=store.SCHEMA,quality=q)

    def test_publication_verifies_reencoded_photos_before_replacement(self):
        self.queue(self.a,self.b)
        first=self.picture_story(self.a,[2,5,9],86)
        second=self.picture_story(self.b,[9,2,4,5],95,extra=2)
        self.assertFalse(set(first['assets'])&set(second['assets']))
        self.assertIsNotNone(self.db.publish(self.a,first))
        self.assertIsNotNone(self.db.publish(self.b,second))
        self.assertEqual(self.row(self.a)['state'],'retired')
        self.assertEqual(self.row(self.b)['state'],'ready')
        self.assertEqual(self.db.completed_count(),1)

    def test_missing_citation_requires_full_gallery_and_post_confirmation(self):
        self.queue(self.a,self.b)
        first=self.picture_story(self.a,[4,5],86,no_thread=True)
        second=self.picture_story(self.b,[5,4],91,extra=3)
        # Only the cover file is identical. Both posts and photos are
        # needed, even if the canonical story link is absent on one site.
        second['html']=second['html'].replace(second['assets'][1],first['assets'][0])
        second['assets'][1]=first['assets'][0]
        self.db.publish(self.a,first)
        self.assertIsNotNone(self.db.publish(self.b,second))
        self.assertEqual(self.row(self.a)['state'],'retired')
        self.assertEqual(self.db.completed_count(),1)

    def test_full_larger_gallery_detected_in_both_directions(self):
        a=self.picture_story(self.a,range(23),86)
        b=self.picture_story(self.b,range(14),91)
        left=store._StoryText.read(self.a,a)
        right=store._StoryText.read(self.b,b)
        self.assertTrue(store._photo_pair_possible(left,right))
        self.assertTrue(store._photo_pair_possible(right,left))
        self.queue(self.a,self.b)
        self.db.publish(self.a,a)
        self.assertIsNone(self.db.publish(self.b,b))
        self.assertEqual(self.row(self.a)['state'],'ready')
        self.assertEqual(self.db.completed_count(),1)

    def test_same_images_conflicting_thread_or_sparse_evidence_survive(self):
        a=self.picture_story(self.a,[3,4],86)
        b=self.picture_story(self.b,[3,4],91)
        left=store._StoryText.read(self.a,a)
        right=store._StoryText.read(self.b,b)
        right['thread']='another-thread'
        self.assertFalse(store._photo_pair_possible(left,right))
        right['thread']=''
        right['times']=right['times'][:16]
        self.assertFalse(store._photo_pair_possible(left,right))

    def test_large_jpeg_comparison_requires_reduced_decode_and_compatible_orientation(self):
        from PIL import Image
        self.queue(self.a,self.b)
        def sample(url,large=False,orientation=1,progressive=False):
            row=self.picture_story(url,[1,7])
            # Only a small baseline JPEG preview should ever be decoded
            # while comparing this large camera picture.
            im=Image.new('RGB',(3072,2048) if large else (384,256),(50,90,170))
            im.paste((205,114,95),(im.width//2,0,im.width,im.height))
            exif=Image.Exif()
            exif[274]=orientation
            data=io.BytesIO()
            im.save(data,format='JPEG',quality=91,progressive=progressive,exif=exif)
            path=self.db.save_asset(data.getvalue(),'image/jpeg',article=url)['path']
            row.update(html=row['html'].replace(row['thumb'],path),thumb=path,assets=[path,row['assets'][1]])
            return row
        a=sample(self.a)
        self.db.publish(self.a,a)
        def compare(**kwargs):
            b=sample(self.b,**kwargs)
            self.assertFalse(store._story_match(store._StoryText.read(self.a,a),store._StoryText.read(self.b,b)))
            return self.db._matching_photos(self.b,store._StoryText.read(self.b,b),b['assets'])
        self.assertEqual(compare(large=True),{(self.a,self.row(self.a)['revision'])})
        self.assertFalse(compare(large=True,progressive=True))
        self.assertFalse(compare(orientation=6))
        with patch('PIL.JpegImagePlugin.JpegImageFile.draft',return_value=None):
            self.assertFalse(compare(large=True))

    def test_solid_color_is_not_a_photographic_match(self):
        from PIL import Image
        self.queue(self.a,self.b)
        def card(url,quality):
            row=self.picture_story(url,[1,7])
            data=io.BytesIO()
            Image.new('RGB',(384,256),(150,20,75)).save(data,format='JPEG',quality=quality)
            path=self.db.save_asset(data.getvalue(),'image/jpeg',article=url)['path']
            row.update(html=row['html'].replace(row['thumb'],path),thumb=path,assets=[path,row['assets'][1]])
            return row
        left,right=card(self.a,85),card(self.b,94)
        self.assertNotEqual(left['thumb'],right['thumb'])
        self.assertFalse(store._story_match(store._StoryText.read(self.a,left),store._StoryText.read(self.b,right)))
        self.db.publish(self.a,left)
        self.assertFalse(self.db._matching_photos(self.b,store._StoryText.read(self.b,right),right['assets']))

    def test_identical_article_copy_with_a_different_album_survives(self):
        self.queue(self.a,self.b)
        self.db.publish(self.a,self.picture_story(self.a,[2,5,9]))
        self.db.publish(self.b,self.picture_story(self.b,[3,6,7],91))
        self.assertEqual(self.db.completed_count(),2)

    def test_same_cover_is_not_proof_of_an_identical_gallery(self):
        self.queue(self.a,self.b)
        self.db.publish(self.a,self.picture_story(self.a,[1,2,4,6]))
        self.db.publish(self.b,self.picture_story(self.b,[1,3,5,9]))
        self.assertEqual(self.db.completed_count(),2)

    def test_same_gallery_different_date_does_not_compare_pixels(self):
        self.queue(self.a,self.b)
        first=self.picture_story(self.a,[4,5,9])
        second=self.picture_story(self.b,[9,4,5],95,day=25)
        self.db.publish(self.a,first)
        with patch('PIL.Image.open',side_effect=AssertionError('unrelated pictures touched')):
            self.db.publish(self.b,second)
        self.assertEqual(self.db.completed_count(),2)

    def test_unverified_gallery_or_stale_revision_is_never_positive_proof(self):
        self.queue(self.a,self.b)
        first=self.picture_story(self.a,[4,5,9])
        second=self.picture_story(self.b,[9,4,5],95)
        self.db.publish(self.a,first)
        profile=store._StoryText.read(self.b,second)
        proof=self.db._matching_photos(self.b,profile,second['assets'])
        self.assertEqual(proof,{(self.a,self.row(self.a)['revision'])})
        with self.db.connect() as c:
            self.assertFalse(self.db._matching_stories(c,self.b,profile,{(self.a,'stale')}))
        asset=self.db.asset_path(first['assets'][0])
        asset.write_bytes(b'not a valid image')
        self.assertFalse(self.db._matching_photos(self.b,profile,second['assets']))

    def test_single_citation_does_not_merge_different_replies_or_album(self):
        q={'reader_comments':0,'forum_ref':'ch/example/1730000000'}
        def profile(url,body):
            return store._StoryText.read(url,{'title':TITLE,'html':body,'quality':q})
        a=profile(self.a,self.replies(24,PROSE))
        b=profile(self.b,self.replies(24,[t[::-1] for t in PROSE]))
        self.assertFalse(store._story_match(a,b))
        c=profile(self.b,self.replies(24,PROSE))
        a['images']=['a','b','c','d']
        c['images']=['e','f','g','h']
        self.assertFalse(store._story_match(a,c))
        a['images']=c['images']=[]
        a['players']=['a']
        c['players']=['b']
        self.assertFalse(store._story_match(a,c))

    def test_mixed_older_timestamp_labels_and_structured_reply_headers(self):
        q={'reader_comments':0,'forum_ref':'ch/example/1730000000'}
        left=''.join(f'<div>{i}： 名無しさん 2026/12/24(木) 07:{i:02}:30.01</div><p>{s}</p>' for i,s in enumerate(PROSE,1))
        first=store._StoryText.read(self.a,{'title':TITLE,'html':left,'quality':q})
        second=store._StoryText.read(self.b,{'title':TITLE,'html':self.replies(24,PROSE),'quality':q})
        self.assertGreaterEqual(len(first['times']),8)
        self.assertEqual(first['times'],second['times'])
        self.assertEqual(first['thread'],second['thread'])
        without=store._StoryText.read(self.b,{'title':TITLE,'html':left,'quality':dict(q,forum_ref='ch/test/abc')})
        self.assertFalse(without['thread'])
        self.assertEqual(without['times'],[])

    def test_exclude_claimed_storefronts_but_keep_other_article_paths(self):
        for host in ('itsoku.org','jin115.com'):
            url=f'https://{host}/archives/1234.html'
            self.queue(url)
            job=self.db.next_job()
            self.assertEqual(job['link'],url)
            self.assertFalse(self.db.exclude_offer(dict(job,link=f'https://{host}/tag/1234.html')))
            self.assertFalse(self.db.exclude_offer(dict(job,_attempt_number=0)))
            self.assertTrue(self.db.exclude_offer(job))
            self.assertEqual(self.row(url)['state'],'retired')
        self.assertEqual(self.db.completed_count(),0)

    def test_retire_only_claimed_offer_and_use_next_slot(self):
        sale='https://honwaka2ch.livedoor.biz/archives/12345.html'
        self.queue(sale,self.a)
        job=self.db.next_job()
        self.assertEqual(job['link'],sale)
        self.assertFalse(self.db.exclude_offer(dict(job,link=self.a)))
        self.assertFalse(self.db.exclude_offer(dict(job,_attempt_number=50)))
        self.assertTrue(self.db.exclude_offer(job))
        self.assertEqual(self.row(sale)['state'],'retired')
        self.assertFalse(self.db.exclude_offer(job))
        self.assertEqual(self.db.completed_count(),0)
        self.assertEqual(self.db.next_job()['link'],self.a)
        self.publish(self.a)
        self.assertEqual(self.db.completed_count(),1)

    def test_gossip_container_and_nested_post_count_as_one(self):
        doc='<div data-gossip-reply-unit="1"><div data-reader-head="1">1 名前</div>'+\
            '<div data-reader-post="1">この日の記録</div></div>'
        p=store._StoryText.read(self.a,{'title':TITLE,'html':doc})
        self.assertEqual(p['replies'],1)

    def test_short_replies_use_full_timestamps_and_text(self):
        texts=[t[:11] for t in PROSE]
        self.queue(self.a,self.b,self.c)
        self.publish(self.a,self.replies(24,texts))
        self.publish(self.b,self.replies(24,texts+['天文台を見てきたよ']),title='年末の街の風景を歩いて発見')
        self.assertEqual(self.db.completed_count(),1)
        self.assertEqual(self.row(self.b)['state'],'ready')
        self.publish(self.c,self.replies(25,texts))
        self.assertEqual(self.db.completed_count(),2)

    def test_common_quote_and_different_responses_are_not_reposts(self):
        self.queue(self.a,self.b)
        for u,posts in [(self.a,[t[:9] for t in PROSE]),(self.b,[t[-10:] for t in PROSE])]:
            self.publish(u,story()+self.replies(24 if u==self.a else 25,posts))
        self.assertEqual(self.db.completed_count(),2)

    def test_shared_headline_and_long_quotes_leave_distinct_short_replies(self):
        # Seven common posts, but separate authors selected five and fourteen
        # other replies respectively. Only one side retained their dates.
        common=PROSE[:5]+['印象に残った写真だ','次回も訪ねたいね']
        edited=common+[PROSE[5]]+[t[:10] for t in PROSE[6:]]
        longer=common+[t[::-1] for t in PROSE]+[t[-11:] for t in PROSE[5:9]]
        def read(url,items,dated):
            text=self.replies(25,items)
            if not dated:
                text=text.replace('2026/12/25 ','')
            return store._StoryText.read(url,{'title':TITLE,'html':text})
        left=read(self.a,edited,False)
        right=read(self.b,longer,True)
        self.assertEqual([len(p['posted']) for p in (left,right)],[12,21])
        self.assertFalse(store._story_match(left,right))
        self.assertFalse(store._story_match(right,left))
        # A genuinely expanded edition still supersedes the shorter article.
        self.assertTrue(store._story_match(left,read(self.b,edited+longer[-5:],True)))

    def test_two_photo_issues_need_independent_conversation_proof(self):
        same='https://a.example/archives/101.html'
        self.queue(self.a,same,self.c)
        captions=['懐かしい写真その一','路面電車の記録','鉄橋を渡る朝の風景']+['写真']*10
        self.publish(self.a,self.replies(24,captions),pics=8)
        self.publish(same,self.replies(24,captions),title='過去の街並みを振り返る、最後の特別公開',pics=8)
        self.assertEqual(self.db.completed_count(),1)
        self.publish(self.c,self.replies(25,captions),title='過去の街並みを振り返る、最後の特別公開',pics=8)
        self.assertEqual(self.db.completed_count(),2)

    def test_corrupt_normal_uses_standby_without_consuming_new_or_duplicating_repair(self):
        self.queue(self.a,self.b,self.c)
        self.publish(self.a)
        self.publish(self.b,'<p>待機分は独立した記事</p>')
        self.publish(self.c,'<p>新着の別記事</p>')
        cutoff=time.time()+2
        self.db.set_status('new_buffer_cutoff',cutoff)
        with self.db.connect() as c:
            c.execute("UPDATE articles SET release_time=0 WHERE url=?",(self.b,))
            c.execute("UPDATE articles SET release_time=? WHERE url=?",(cutoff+1,self.c))
        row=self.row(self.a)
        self.db.fail(self.a,'不足',observed=(row['body_file'],row['revision']))
        self.db.maintain()
        self.assertGreater(self.row(self.b)['release_time'],0)
        self.assertLessEqual(self.row(self.b)['release_time'],cutoff)
        self.assertEqual(self.row(self.c)['release_time'],cutoff+1)
        self.assertEqual(self.db.buffer_count(),1)
        self.assertTrue((self.db.bodies/row['body_file']).is_file())
        self.publish(self.a)
        self.assertEqual(self.row(self.a)['release_time'],0)
        self.assertEqual(self.db.completed_count(),3)
        with self.db.connect() as c:self.assertEqual(c.execute('SELECT count(*) FROM replacement_slots').fetchone()[0],0)

    def test_early_repair_cancels_substitution_when_standby_not_yet_used(self):
        self.queue(self.a,self.b)
        self.publish(self.a)
        self.publish(self.b,'<p>待機中の別記事</p>')
        self.db.set_status('new_buffer_cutoff',time.time()+1)
        with self.db.connect() as c:c.execute("UPDATE articles SET release_time=0 WHERE url=?",(self.b,))
        row=self.row(self.a)
        self.db.fail(self.a,'不足',observed=(row['body_file'],row['revision']))
        self.publish(self.a)
        self.db.maintain()
        self.assertEqual(self.row(self.b)['release_time'],0)
        self.assertEqual(self.row(self.a)['release_time'],row['release_time'])

    def test_legacy_incomplete_does_not_occupy_a_normal_slot(self):
        self.queue(self.a,self.b)
        self.publish(self.a,warnings=[dict(media_type='x',required_reply=True,completed=False)])
        self.publish(self.b,'<p>利用可能な別の記事</p>')
        self.db.set_status('new_buffer_cutoff',time.time()+2)
        with self.db.connect() as c:
            self.db._forget_story(c,self.a)
            c.execute("UPDATE articles SET release_time=0 WHERE url=?",(self.b,))
        self.db.index_existing()
        self.db.maintain()
        self.assertEqual(self.db.completed_count(),1)
        self.assertGreater(self.row(self.b)['release_time'],0)

    def test_richer_hidden_winner_retains_visible_story_in_either_index_order(self):
        for winner_first in (False,True):
            with self.subTest(winner_first=winner_first), tempfile.TemporaryDirectory() as tmp:
                self.db=store.ReadyStore(tmp)
                self.queue(self.a,self.b)
                self.publish(self.a)
                with self.db.connect() as c:self.db._forget_story(c,self.a)
                self.publish(self.b,pics=2)
                self.db.set_status('new_buffer_cutoff',time.time()+1)
                with self.db.connect() as c:
                    c.execute('UPDATE articles SET release_time=0 WHERE url=?',(self.b,))
                    if not winner_first:self.db._forget_story(c,self.b)
                slot=self.row(self.a)['release_time']
                self.db.index_existing()
                self.assertEqual(self.db.completed_count(),1)
                self.assertEqual(self.row(self.b)['state'],'ready')
                self.assertEqual(self.row(self.b)['release_time'],slot)
                with self.db.connect() as c:
                    self.assertEqual(c.execute('SELECT count(*) FROM replacement_slots').fetchone()[0],0)

    def test_no_external_resource_hints_in_published_snapshot(self):
        self.queue(self.a)
        for element in ('<link rel="preload" href="https://example.test/no.jpg">','<base href="https://example.test/">',
                        '<meta http-equiv="refresh" content="2">','<div background="/beacon">表示</div>',
                        '<a href="/next" ping="/track">リンク</a>'):
            with self.subTest(element=element),self.assertRaises(ValueError):
                self.publish(self.a,story()+element)

    def test_prior_image_removal_requeues_without_destroying_the_old_file(self):
        self.queue(self.a,self.b)
        self.publish(self.a,pics=1)
        row=self.row(self.a)
        body=self.db.bodies/row['body_file']
        before=body.read_bytes()
        photo=self.db.save_asset(b'image 0','image/png')['path']
        missing=self.db.save_asset(b'image 1','image/png')['path']
        with self.db.connect() as c:self.db._forget_story(c,self.a)
        with patch.object(store,'REMOVED_IMAGE_SHA256',missing.rsplit('/',1)[1].split('.')[0],create=True):
            self.assertEqual(self.db.index_existing(),0)
            self.assertEqual(self.db.completed_count(),0)
            self.assertEqual(self.row(self.a)['state'],'retry')
            self.assertEqual(body.read_bytes(),before)
            with self.assertRaisesRegex(ValueError,'Imgur'):
                self.publish(self.b,pics=1)
            self.assertEqual(self.db.completed_count(),0)
            self.assertTrue(self.db.asset_path(photo).is_file())
            self.assertTrue(self.db.asset_path(missing).is_file())
        self.publish(self.b,pics=1)
        self.assertEqual(self.db.completed_count(),1)

    def test_archive_with_failed_required_media_keeps_bytes_but_not_ready(self):
        self.queue(self.a)
        self.publish(self.a,warnings=[dict(media_type='x',required_reply=True,completed=False)])
        row=self.row(self.a)
        with self.db.connect() as c:self.db._forget_story(c,self.a)
        self.assertEqual(self.db.index_existing(),0)
        self.assertEqual(self.db.completed_count(),0)
        self.assertTrue((self.db.bodies/row['body_file']).is_file())
        self.assertEqual(self.row(self.a)['state'],'retry')

    def test_generic_thumbnail_not_identity_or_body(self):
        self.queue(self.a,self.b)
        for u in (self.a,self.b):
            self.publish(u,'<p>小さな告知</p>')
        self.assertEqual(self.db.completed_count(),2)

    def test_reader_comments_cannot_replace_real_body(self):
        self.queue(self.a)
        for body in ('<div hidden>記事</div>','<div style="display:none">本文</div>',
                     '<section class="site-feedback-section">コメント数 100</section>',
                     '<div class="reply-meta">1 名前</div>'):
            with self.subTest(body=body),self.assertRaisesRegex(ValueError,'empty extracted article'):
                self.publish(self.a,body)
        self.assertEqual(self.db.completed_count(),0)

    def test_feedbacks_do_not_create_a_false_repost(self):
        self.queue(self.a,self.b)
        for i,u in enumerate((self.a,self.b)):
            self.publish(u,'<p>固有の記事'+str(i)+'</p><section class="site-feedback-section">'+story()+'</section>')
        self.assertEqual(self.db.completed_count(),2)

    def test_publication_rejects_wrong_order_and_duplicate_even_with_same_count(self):
        self.queue(self.a)
        def header(i):return '<div data-reader-head="%s">投稿者</div>'%i
        def body(i):return '<div data-reader-post="%s">同じ内容の発言</div>'%i
        def row(i):return header(i)+body(i)
        q=dict(reader_comments=0,forum=dict(strict=True,source=2,identified=2,ordered=True,
                                           measured=2,retained=2,sourceEmpty=[]))
        for bad in (row(1)+row(1),row(2)+row(1),header(1)+body(2)+header(2)+body(1),
                    row(1)+body(2),row(1)+header(2)+header(2)+body(2)):
            with self.subTest(bad=bad),self.assertRaisesRegex(ValueError,'記事品質'):
                self.publish(self.a,story()+bad,quality=q)
        self.assertEqual(self.db.completed_count(),0)
        q['forum']['sourceEmpty']=['2']
        self.publish(self.a,story()+row(1)+header(2)+row('p2_1'),quality=q)
        self.assertEqual(self.db.completed_count(),1)

    def test_worker_proof_rejects_same_count_replacement_and_reordered_comments(self):
        self.queue(self.a)
        def comment(n, text):
            return ('<div class="site-feedback-card" data-comment-number="'+n+'">'
                    '<div class="site-feedback-meta">読者'+n+'</div>'
                    '<div class="site-feedback-body">'+text+'</div></div>')
        first, last = comment('1','最初 &amp; 本文'), comment('2','末尾の返信🙂')
        def markup(cards):
            return story()+'<section class="site-feedback-section" data-reader-feedback="1">'+cards+'</section>'
        good=markup(first+last)
        digest=hashlib.sha256(good.encode('utf-8')).hexdigest()
        stats=dict(kind='structured',expected=2,verified=2,appended=2,final=2)
        quality=dict(reader_comments=2,version=2,markup_sha256=digest)
        for bad in (markup(last+first),markup(first+first),good.replace('返信','誤植'),good.replace('返信',''),
                    good.replace('読者1','読者3'),good.replace('最初','最後')):
            with self.subTest(size=len(bad)),self.assertRaisesRegex(ValueError,'記事品質'):
                self.publish(self.a,bad,quality=quality,comment_stats=stats)
        for token in ('',None,digest[:17]):
            with self.assertRaisesRegex(ValueError,'記事品質'):
                self.publish(self.a,good,quality=dict(quality,markup_sha256=token),comment_stats=stats)
        self.assertEqual(self.db.completed_count(),0)
        self.publish(self.a,good,quality=quality,comment_stats=stats)
        self.assertEqual(self.db.completed_count(),1)
        self.assertIn('末尾の返信🙂',self.db.article(self.a)['html'])

    def test_worker_html_proof_still_matches_after_local_proxy_repair(self):
        self.queue(self.a)
        worker = story() + ('<footer hidden><a class="prepared-image-fallback" '
            'href="http://127.0.0.1:61002/api/proxy?url=https%3A%2F%2Fexample.test%2Fp">出典</a></footer>')
        proof = dict(version=2, reader_comments=0,
                     markup_sha256=hashlib.sha256(worker.encode('utf-8')).hexdigest())
        self.publish(self.a, worker, quality=proof)
        saved = self.db.article(self.a)
        self.assertNotIn('127.0.0.1', saved['html'])
        self.assertIn('https://example.test/p', saved['html'])
        self.assertEqual(saved['quality']['markup_sha256'],hashlib.sha256(saved['html'].encode()).hexdigest())
        self.assertEqual(proof['markup_sha256'],hashlib.sha256(worker.encode()).hexdigest())

    @staticmethod
    def feedback(body,comments):
        cards=''.join('<div class="site-feedback-card"><div class="site-feedback-meta">読者 '+str(i)+
                      '</div><div class="site-feedback-body">'+message+'</div></div>'
                      for i,message in enumerate(comments,1))
        n=len(comments)
        return dict(body=body+'<section class="site-feedback-section">'+cards+'</section>',
                    comment_stats=dict(kind='structured',expected=n,verified=n,appended=n,final=n))

    def test_reader_discussion_wins_a_close_call_in_both_orders(self):
        # Two reports share the same conversation and photos. The longer
        # version adds several replies, the other has a full reader discussion.
        comments=[line+'私が見学した日の感想です。' for line in PROSE]
        longer=story(PROSE+['見学の受付で配布される地図には、園内のおすすめの散歩道や、'
                            '各休憩所から見える街の風景と季節の花の説明が載っていました。各月の観察会の予定や申し込み先、集合場所の記載もありました。'])
        for reverse in [False,True]:
            with self.subTest(reverse=reverse),tempfile.TemporaryDirectory() as d:
                self.db=store.ReadyStore(d)
                self.queue(self.a,self.b)
                jobs=[(self.a,self.feedback(story(),comments)),(self.b,dict(body=longer))]
                for u,kwargs in jobs[::-1] if reverse else jobs:
                    self.publish(u,**kwargs)
                self.assertEqual(self.db.completed_count(),1)
                winner=self.db.article(self.a)
                self.assertIsNotNone(winner)
                self.assertEqual(winner['comment_stats']['final'],len(comments))
                self.assertIn(comments[-1],winner['html'])

    def test_quoted_names_and_repeats_cannot_outvote_a_real_discussion(self):
        self.queue(self.a,self.b)
        comments=['<strong>見学した日の感想</strong><br>'+line for line in PROSE]
        padding='<span hidden>'+('広告コメントの複製'*32)+'</span>'
        repeated=['同じ感想の引用です。'+padding+str(i%2) for i in range(len(comments))]
        self.publish(self.a,**self.feedback(story(),repeated))
        self.publish(self.b,**self.feedback(story(),comments))
        self.assertEqual(self.db.completed_count(),1)
        self.assertIsNotNone(self.db.article(self.b))
        self.assertIn(comments[-1],self.db.article(self.b)['html'])

    def test_structured_cards_need_one_nonempty_visible_body_per_comment(self):
        self.queue(self.a)
        stats=dict(kind='structured',expected=1,verified=1,appended=1,final=1)
        def markup(fields):
            return story()+('<section class="site-feedback-section" data-reader-feedback="1">'
                    '<div class="site-feedback-card"><div class="site-feedback-meta">読者</div>'+fields+'</div></section>')
        def field(text):
            return '<div class="site-feedback-body">'+text+'</div>'
        for bad in ('',field(' '),field('&#8203;'),field('<br>'),field('<span hidden>隠れた本文</span>'),
                    field('<div style="display:none">不可視</div>'),field('本文')+field('別の本文')):
            with self.subTest(length=len(bad)),self.assertRaisesRegex(ValueError,'記事品質'):
                self.publish(self.a,markup(bad),quality=dict(reader_comments=1),comment_stats=stats)
        self.assertEqual(self.db.completed_count(),0)
        self.publish(self.a,markup(field('一')),quality=dict(reader_comments=1),comment_stats=stats)
        self.assertEqual(self.db.completed_count(),1)

    def test_ordinal_and_earlier_post_cannot_hide_the_loss_of_last_reply(self):
        self.queue(self.a)
        quality=dict(reader_comments=0,forum=dict(ordered=True,strict=True,source=2,identified=2,
                     measured=1,retained=1,sourceEmpty=[]))
        def markup(last):
            return ('<div data-reader-head="1">1</div><div data-reader-post="1">普通の投稿</div>'
                    '<div data-reader-head="2">2</div><div data-reader-post="2">'+last+'</div>')
        for bad in ('','<br>','<i>\u200b</i>','<span style="visibility:hidden">隠れたレス</span>'):
            with self.subTest(length=len(bad)),self.assertRaisesRegex(ValueError,'記事品質'):
                self.publish(self.a,markup(bad),quality=quality)
        self.assertEqual(self.db.completed_count(),0)
        self.publish(self.a,markup('？'),quality=quality)
        self.assertEqual(self.db.completed_count(),1)

    def test_quality_rejects_lost_forum_and_lost_comments(self):
        self.queue(self.a)
        cases=[dict(reader_comments=2),dict(reader_comments=0,forum=dict(measured=8,retained=7)),
               dict(reader_comments=0,forum=dict(strict=True,source=1,identified=1))]
        for q in cases:
            with self.subTest(quality=q),self.assertRaisesRegex(ValueError,'記事品質'):
                self.publish(self.a,quality=q)
        self.assertEqual(self.db.completed_count(),0)

    def test_missing_order_proof_rejected_even_when_card_count_matches(self):
        self.queue(self.a)
        markup=story() + ('<section class="site-feedback-section" data-reader-feedback="1">'
            '<div class="site-feedback-card"><div class="site-feedback-body">投稿</div></div></section>')
        stats=dict(kind='structured',expected=1,appended=1,final=1)
        with self.assertRaisesRegex(ValueError,'読者コメントが不足'):
            self.publish(self.a,markup,quality=dict(reader_comments=1),comment_stats=dict(stats,verified=0))
        self.assertEqual(self.db.completed_count(),0)
        self.publish(self.a,markup,quality=dict(reader_comments=1),comment_stats=dict(stats,verified=1))
        self.assertEqual(self.db.completed_count(),1)

    def test_later_media_are_required_but_a_poster_cannot_replace_the_movie(self):
        self.queue(self.a)
        self.db.next_job()
        for kind in ('image','gif','x-image','x-video','video'):
            with self.subTest(kind=kind), self.assertRaisesRegex(ValueError,'メディア未完了'):
                self.publish(self.a, warnings=[dict(completed=False, required_reply=False, media_type=kind)],
                             quality=dict(reader_comments=0))
            self.assertEqual(self.db.completed_count(),0)
        self.publish(self.a, warnings=[dict(completed=False, required_reply=False, media_type='video-poster')],
                     quality=dict(reader_comments=0))
        self.assertEqual(self.db.completed_count(),1)

    def test_missing_instagram_in_later_reply_stays_out_of_ready_count(self):
        self.queue(self.a)
        self.db.next_job()
        quality=dict(reader_comments=0)
        failed='<p class="instagram-static-fallback">Instagram投稿画像を取得できませんでした</p>'
        with self.assertRaisesRegex(ValueError,'画像を取得'):
            self.publish(self.a,story()+failed,quality=quality)
        self.assertEqual(self.db.completed_count(),0)
        self.publish(self.a,story()+'<footer hidden>'+failed+'</footer>',quality=quality)
        self.assertEqual(self.db.completed_count(),1)

    def test_partial_instagram_does_not_replace_a_good_snapshot(self):
        self.queue(self.a)
        self.publish(self.a,story(),quality=dict(reader_comments=0))
        before=self.row(self.a)
        for kind in ('instagram-image','instagram-post'):
            with self.subTest(kind=kind), self.assertRaisesRegex(ValueError,'メディア未完了'):
                self.publish(self.a,story()+'<p>新しい本文</p>',pics=1,quality=dict(reader_comments=0),
                             warnings=[dict(media_type=kind,completed=False,required_reply=False)])
        self.assertEqual(self.row(self.a)['revision'],before['revision'])
        self.assertEqual(self.db.completed_count(),1)
        self.assertTrue(self.db.reprepare(self.a))
        self.db.next_job()
        self.assertEqual(self.db.article(self.a)['html'],story())
        self.publish(self.a,story()+'<p>修復済み</p>',quality=dict(reader_comments=0),
                     warnings=[dict(media_type='instagram-image',completed=True)])
        self.assertNotEqual(self.row(self.a)['revision'],before['revision'])

    def test_fallback_and_unresolved_required_media_are_retryable(self):
        self.queue(self.a)
        self.db.next_job()
        with self.assertRaisesRegex(ValueError,'画像を取得'):
            self.publish(self.a,story()+'<span class="prepared-image-fallback">再試行</span>',
                         quality=dict(reader_comments=0))
        with self.assertRaisesRegex(ValueError,'メディア未完了'):
            self.publish(self.a,warnings=[dict(completed=False,required_reply=True,media_type='image')],
                         quality=dict(reader_comments=0))
        self.db.fail(self.a,'記事品質: 必須メディア未完了')
        with self.db.connect() as c:c.execute("UPDATE articles SET retry_at=0")
        job=self.db.next_job()
        self.assertTrue(job['_force_article_refresh'])
        self.assertEqual(job['_attempt_number'],2)
        self.assertEqual(self.db.completed_count(),0)

    def test_failed_refresh_does_not_replace_long_valid_article(self):
        self.queue(self.a)
        self.publish(self.a,story()*4)
        prev=self.row(self.a)
        self.assertTrue(self.db.reprepare(self.a))
        self.db.next_job()
        with self.assertRaisesRegex(ValueError,'既存の本文'):
            self.publish(self.a,'<p>最初のみ</p>')
        self.assertEqual(self.row(self.a)['revision'],prev['revision'])
        self.assertEqual(self.db.article(self.a)['html'],story()*4)

    def test_rollback_during_richer_publication_keeps_first_index_and_lease(self):
        self.queue(self.a,self.b)
        self.publish(self.a)
        with patch.object(self.db,'atomic',side_effect=OSError('test disk full')):
            with self.assertRaises(OSError):self.publish(self.b,pics=0,body=story()+story(PROSE[-2:]))
        self.assertEqual(self.row(self.a)['state'],'ready')
        self.assertEqual(self.db.completed_count(),1)
        self.assertIsNone(self.publish(self.b))

    def test_legacy_duplicate_releases_only_one_committed_replacement(self):
        self.queue(self.a,self.b,self.c)
        self.publish(self.a)
        with self.db.connect() as c:self.db._forget_story(c,self.a)
        self.publish(self.b)
        self.publish(self.c,'<div>待機の別記事</div>')
        self.db.set_status('new_buffer_cutoff',time.time()+2)
        with self.db.connect() as c:
            c.execute("UPDATE articles SET release_time=0 WHERE url=?",(self.c,))
            c.execute('DELETE FROM article_fingerprints')
            c.execute('DELETE FROM article_probes')
        self.assertEqual(self.db.index_existing(),3)
        self.db.maintain()
        self.assertEqual(self.db.completed_count(),2)
        self.assertGreater(self.row(self.c)['release_time'],0)
        self.assertEqual(self.db.index_existing(),0)
        self.assertEqual(self.db.buffer_count(),0)

    def test_confirmed_duplicate_does_not_occupy_next_discovery_slot(self):
        self.queue(self.a,self.b)
        self.publish(self.a)
        self.publish(self.b)
        with patch.object(store,'MAX_BODY_CACHE',1),patch.object(store,'MAX_NEW_BUFFER',1),patch.object(self.db,'standby_target',return_value=0):
            self.queue(self.a,self.b,self.c)
        self.assertEqual(self.db.next_job()['link'],self.c)

    def test_prior_title_only_skip_is_reversible(self):
        self.queue(self.a)
        with self.db.connect() as c:
            c.execute("UPDATE articles SET state='evicted',error='類似タイトル重複(48h): previously'")
        self.queue(self.a)
        self.assertEqual(self.db.next_job()['link'],self.a)

    def test_metadata_without_a_known_publisher_waits_for_the_verified_listing(self):
        self.queue(self.a,self.b)
        self.publish(self.a)
        body=self.db.bodies/self.row(self.a)['body_file']
        with self.db.connect() as c:
            c.execute("UPDATE articles SET item='[',state='retry' WHERE url=?",(self.a,))
            c.execute("DELETE FROM topic_history WHERE url=?",(self.a,))
        self.assertEqual(self.db.next_job()['link'],self.b)
        self.assertIsNone(self.db.next_job())
        self.assertEqual(self.row(self.a)['state'],'failed')
        self.assertEqual(self.db.completed_count(),0)
        self.assertTrue(body.is_file())
        permitted=[self.item(u)['source'] for u in (self.a,self.b)]
        self.db.filter_unpublished_sources(permitted)
        self.assertIsNone(self.db.next_job())
        self.db.discover([self.item(self.a)],authoritative=True)
        self.db.filter_unpublished_sources(permitted)
        recovered=self.db.next_job()
        self.assertEqual(recovered['link'],self.a)
        self.assertEqual(recovered['source'],permitted[0])
        self.assertTrue(recovered['_force_article_refresh'])
        self.publish(self.a)
        self.assertEqual(self.db.completed_count(),1)

    def test_source_review_is_scoped_to_known_origins_after_metadata_loss(self):
        self.queue(self.a,self.b)
        self.publish(self.a)
        self.publish(self.b,'<p>許可対象でなくなった別のサイト</p>')
        with self.db.connect() as c:
            c.execute("UPDATE articles SET item='[]'")
        self.assertEqual(self.db.filter_unpublished_sources([self.item(self.a)['source']]),1)
        self.assertEqual(self.row(self.b)['state'],'retired')
        self.assertEqual([i['link'] for i in self.db.list_ready()],[self.a])
        self.assertEqual(self.row(self.a)['state'],'ready')
        self.assertIsNone(self.db.next_job())

    def test_truncated_valid_json_is_not_served_under_a_real_revision(self):
        self.queue(self.a,self.b)
        self.publish(self.a)
        self.publish(self.b,'<p>正常な別の記事</p>')
        orig=self.db.article(self.a)
        path=self.db.bodies/self.row(self.a)['body_file']
        body=json.loads(path.read_bytes())
        self.assertEqual(orig['html'],body['html'])
        body['html']=body['html'][:24]
        path.write_text(json.dumps(body))
        self.assertIsNone(self.db.article(self.a))
        self.assertEqual(self.db.completed_count(),1)
        self.assertEqual([a['link'] for a in self.db.list_ready()],[self.b])
        self.assertTrue(path.is_file())
        job=self.db.next_job()
        self.assertEqual(job['link'],self.a)
        self.assertTrue(job['_force_article_refresh'])
        self.publish(self.a)
        self.assertEqual(orig['html'],self.db.article(self.a)['html'])

    def test_undecodable_file_or_rewritten_asset_list_cannot_poison_the_viewer_cache(self):
        self.queue(self.a,self.b)
        self.publish(self.a)
        self.publish(self.b,'<p>画像メタデータの異常を再現</p>')
        (self.db.bodies/self.row(self.a)['body_file']).write_bytes(b'\xff{"html":"text"}')
        path=self.db.bodies/self.row(self.b)['body_file']
        body=json.loads(path.read_bytes())
        body['assets']=[{}]
        path.write_text(json.dumps(body))
        self.assertIsNone(self.db.article(self.a))
        self.assertIsNone(self.db.article(self.b))
        self.assertEqual(self.db.completed_count(),0)

    def test_missing_or_short_download_asset_cannot_succeed_with_a_stale_index(self):
        self.queue(self.a,self.b)
        self.publish(self.a,pics=1)
        self.publish(self.b,'<p>重複しない記事</p>',pics=2)
        for u in (self.a,self.b):
            info=self.db.app_cache_info(u)
            self.assertEqual(len(info['assets']),2 if u==self.a else 3)
        assets=json.loads(self.row(self.a)['assets'])
        photo=next(f for f in assets if f!=self.row(self.a)['thumb'])
        original=self.db.asset_path(photo).read_bytes()
        self.db.asset_path(photo).unlink()
        self.assertIsNone(self.db.app_cache_info(self.a))
        self.db.asset_path(photo).write_bytes(original)
        self.assertIsNotNone(self.db.app_cache_info(self.b))
        other=next(f for f in json.loads(self.row(self.b)['assets']) if f not in assets)
        self.db.asset_path(other).write_bytes(b'a')
        self.assertIsNone(self.db.app_cache_info(self.b))
        self.assertEqual(self.db.completed_count(),0)
        self.assertEqual(self.db.app_manifest('all'),[])

    def test_article_and_photo_candidates_are_bounded_by_matches_not_all_ready_rows(self):
        from contextlib import nullcontext
        # Measure SQLite VM work, independent of the clock or the host's load.
        self.queue(self.a)
        self.publish(self.a)
        with self.db.connect() as c:
            profile=json.loads(c.execute("SELECT data FROM article_fingerprints WHERE url=?",(self.a,)).fetchone()[0])
            # Exercise a multi-token lookup. The former plan scanned every
            # ready article even when there was exactly one matching message.
            self.assertGreaterEqual(len(list(store._story_tokens(profile))),5)
            photo=dict(profile,images=['notpresent'],players=[],thread='missing',
                       times=[str(i) for i in range(12)],posted=[str(i) for i in range(10)])
            self.assertTrue(list(store._story_tokens(photo)))
            def measured():
                ticks=[]
                c.set_progress_handler(lambda:ticks.append(1) or 0,100)
                try:
                    matches=self.db._matching_stories(c,self.c,profile)
                    with patch.object(self.db,'connect',return_value=nullcontext(c)):
                        self.assertEqual(self.db._matching_photos(self.c,photo,[]),set())
                finally:
                    c.set_progress_handler(None,0)
                return [(row['url'],row['hits'],reason) for row,_,reason in matches],len(ticks)
            before,low=measured()
            self.assertEqual([row[0]for row in before],[self.a])
            n=2999
            others=[('https://unrelated.example/'+str(i),'r'+str(i)) for i in range(n)]
            c.executemany("""INSERT INTO articles
                (url,item,source_time,ready_time,state,body_file,schema_version,release_time,revision)
                VALUES (?, '{}', 1, 2, 'ready', 'mock', ?, 1, ?)""",
                [(u,store.SCHEMA,r) for u,r in others])
            c.executemany("INSERT INTO article_fingerprints VALUES (?,?,'{}')",others)
            c.executemany("INSERT INTO article_probes VALUES (?,?)",[('z'+r,u) for u,r in others])
            after,high=measured()
            self.assertEqual(before,after)
            self.assertLessEqual(high,low+20,'lookup scaled with unrelated articles')

    def test_visible_missing_body_is_not_a_valid_refresh_fallback(self):
        self.queue(self.a,self.b)
        self.publish(self.a)
        self.publish(self.b,'<p>補充対象の記事</p>')
        cutoff=time.time()+2
        self.db.set_status('new_buffer_cutoff',cutoff)
        with self.db.connect() as c:
            c.execute("UPDATE articles SET release_time=0 WHERE url=?",(self.b,))
        path=self.db.bodies/self.row(self.a)['body_file']
        path.unlink()
        self.assertEqual(self.db.list_ready(),[])
        self.assertEqual(self.db.completed_count(),1)
        self.assertEqual(self.db.new_buffer_status()['standby_ready'],1)
        self.db.maintain()
        self.assertEqual([e['link'] for e in self.db.list_ready()],[self.b])
        job=self.db.next_job()
        self.assertTrue(job['_force_article_refresh'])
        self.assertEqual(job['link'],self.a)
        self.publish(self.a)
        self.assertEqual(self.db.standby_count(),1)
        self.assertEqual(self.db.completed_count(),2)
        self.assertEqual(self.db.buffer_count(),0)

    def test_zero_byte_new_body_does_not_inflate_acknowledgment(self):
        self.queue(self.a,self.b)
        self.publish(self.a)
        self.publish(self.b,'<p>別の正常な新着</p>')
        self.db.set_status('new_buffer_cutoff',time.time()-5)
        self.assertEqual(self.db.buffer_count(),2)
        (self.db.bodies/self.row(self.a)['body_file']).write_bytes(b'')
        self.assertEqual([x['link'] for x in self.db.list_ready()],[self.b])
        self.assertEqual(self.db.buffer_count(),1)
        self.assertEqual(self.db.completed_count(),1)
        self.assertEqual([x['url'] for x in self.db.app_manifest('all')],[self.b])
        self.db.consume_new_buffer()
        self.assertEqual(self.db.buffer_count(),0)

    def test_corrupted_old_body_does_not_release_in_flight_repair(self):
        self.queue(self.a)
        self.publish(self.a)
        self.assertTrue(self.db.reprepare(self.a))
        self.assertEqual(self.db.next_job()['link'],self.a)
        self.assertEqual(self.row(self.a)['state'],'preparing')
        self.assertEqual(len(self.db.list_ready()),1)
        (self.db.bodies/self.row(self.a)['body_file']).write_text('{"html":" "}')
        self.assertIsNone(self.db.article(self.a))
        self.assertEqual(self.db.completed_count(),0)
        self.assertEqual(self.row(self.a)['state'],'preparing')
        self.assertIsNone(self.db.next_job())
        self.publish(self.a)
        self.assertEqual(self.db.completed_count(),1)
        self.assertEqual(self.row(self.a)['state'],'ready')

    def test_stale_list_fault_cannot_retry_newer_body(self):
        self.queue(self.a)
        self.publish(self.a)
        (self.db.bodies/self.row(self.a)['body_file']).unlink()
        fail=self.db.fail
        def concurrent(url,why,**opts):
            self.assertTrue(self.db.reprepare(url))
            self.assertEqual(self.db.next_job()['link'],url)
            self.publish(url,story()+story(PROSE[:2]))
            return fail(url,why,**opts)
        with patch.object(self.db,'fail',side_effect=concurrent):
            self.db.list_ready()
        self.assertEqual(self.row(self.a)['state'],'ready')
        self.assertEqual([x['link'] for x in self.db.list_ready()],[self.a])

    def test_damaged_manifest_metadata_never_becomes_an_empty_download(self):
        self.queue(self.a,self.b)
        self.publish(self.a)
        self.publish(self.b,'<p>健全な本文</p>')
        with self.db.connect() as c:
            c.execute("UPDATE articles SET assets='[{}]' WHERE url=?",(self.a,))
        self.assertEqual([i['url'] for i in self.db.app_manifest('all')],[self.b])
        self.db.audit()
        self.assertEqual(self.db.completed_count(),1)
        self.assertEqual(self.row(self.a)['state'],'retry')

    def test_bad_list_metadata_cannot_wedge_the_queue_or_switch_source(self):
        self.queue(self.a,self.b)
        self.publish(self.a)
        self.publish(self.b,'<p>別の記事本文</p>')
        with self.db.connect() as c:
            c.execute("UPDATE articles SET item='[]' WHERE url=?",(self.a,))
        self.assertEqual([i['url'] for i in self.db.app_manifest('all')],[self.b])
        self.assertEqual([i['link'] for i in self.db.list_ready()],[self.b])
        self.assertEqual(self.db.completed_count(),1)
        item=self.db.next_job()
        self.assertEqual((item['link'],item['source']),(self.a,self.item(self.a)['source']))
        self.assertTrue(item['_force_article_refresh'])
        self.publish(self.a)
        self.assertEqual({x['link'] for x in self.db.list_ready()},{self.a,self.b})

    def test_missing_asset_is_not_counted_during_retry_or_after_exhaustion(self):
        self.queue(self.a)
        self.publish(self.a,pics=1)
        row=self.row(self.a)
        old=self.db.bodies/row['body_file']
        self.db.asset_path(row['thumb']).unlink()
        self.db.audit()
        self.assertEqual(self.row(self.a)['state'],'retry')
        self.assertEqual(self.db.completed_count(),0)
        self.assertEqual(self.db.list_ready(),[])
        self.assertIsNone(self.db.article(self.a))
        for i in range(store.MAX_RETRY_ATTEMPTS):
            with self.db.connect() as c:c.execute("UPDATE articles SET retry_at=0")
            self.assertEqual(self.db.next_job()['_attempt_number'],i+1)
            self.db.fail(self.a,'画像を取得できない')
        self.assertTrue(old.exists())
        self.assertEqual(self.row(self.a)['state'],'failed')
        self.assertEqual(self.db.completed_count(),0)

    def test_index_rejects_revised_html_with_stale_hash_and_preserves_file(self):
        self.queue(self.a,self.b)
        self.publish(self.a)
        self.publish(self.b,'<p>別の話</p>')
        row=self.row(self.a)
        body=self.db.bodies/row['body_file']
        snapshot=json.loads(body.read_bytes())
        snapshot['html']='<p>途中</p>'
        body.write_text(json.dumps(snapshot))
        with self.db.connect() as c:
            for url in [self.a,self.b]:self.db._forget_story(c,url)
        self.assertEqual(self.db.index_existing(limit=2),1)
        self.assertEqual(self.db.completed_count(),1)
        self.assertEqual(self.row(self.a)['state'],'retry')
        self.assertTrue(body.is_file())
        self.assertEqual(self.db.next_job()['link'],self.a)

    def test_audit_cannot_hide_a_new_generation(self):
        self.queue(self.a)
        self.publish(self.a)
        row=self.row(self.a)
        self.assertTrue(self.db.reprepare(self.a))
        self.assertEqual(self.db.next_job()['link'],self.a)
        self.publish(self.a,story()+story(PROSE[:2]))
        self.assertIsNone(self.db.fail(self.a,'古い結果',observed=(row['body_file'],row['revision'])))
        self.assertEqual(self.db.completed_count(),1)
        self.assertNotEqual(self.row(self.a)['revision'],row['revision'])

    def test_legacy_shared_navigation_cannot_replace_an_article(self):
        urls=['https://digital-thread.com/archives/'+str(i)+'.html' for i in [10,20]]
        self.queue(*urls)
        for url in urls:self.assertIsNotNone(self.publish(url))
        self.assertEqual(self.db.completed_count(),2)
        with self.db.connect() as c:
            for url in urls:self.db._forget_story(c,url)
        self.assertEqual(self.db.index_existing(),2)
        self.assertEqual(self.db.completed_count(),2)
        self.assertEqual(self.db.queue_quality_review(),2)
        self.assertEqual(self.db.queue_quality_review(),0)
        self.assertEqual(self.db.completed_count(),2)

    def test_review_is_bounded_and_new_articles_take_precedence(self):
        self.queue(self.a,self.b,self.c)
        for i,url in enumerate([self.a,self.b,self.c]):
            self.publish(url,'<p>'+PROSE[i]+'</p>')
            with self.db.connect() as c:self.db._forget_story(c,url)
        self.assertEqual(self.db.index_existing(),3)
        self.assertEqual(self.db.queue_quality_review(50),2)
        self.assertEqual(self.db.queue_quality_review(50),0)
        self.queue('https://fresh.example/4')
        self.assertEqual(self.db.next_job()['link'],'https://fresh.example/4')
        self.assertEqual(self.db.completed_count(),3)
        job=self.db.next_job()
        self.assertTrue(job['_force_article_refresh'])
        self.assertIsNotNone(self.db.article(job['link']))
        self.publish(job['link'],'<p>更新後の本文です</p>',quality=dict(reader_comments=0))
        self.assertEqual(self.db.index_existing(),0)

    def test_legacy_refresh_record_is_cancelled_by_successful_replacement(self):
        self.queue(self.a)
        self.publish(self.a)
        with self.db.connect() as c:self.db._forget_story(c,self.a)
        self.assertEqual(self.db.index_existing(),1)
        self.assertTrue(self.db.reprepare(self.a))
        self.assertEqual(self.db.next_job()['link'],self.a)
        self.publish(self.a,story()+story(PROSE[:2]),quality=dict(reader_comments=0))
        self.assertEqual(self.db.queue_quality_review(),0)
        self.assertEqual(self.db.completed_count(),1)


class ArticleMediaQuality(unittest.TestCase):
    def test_saved_jump_movies_stream_only_verified_direct_mp4_targets(self):
        import video_stream as stream
        direct = 'https://video.twimg.com/amplify_video/123/vid/540x300/clip.mp4?tag=21'
        mirrors = ['https://jump.5ch.io/?', 'https://jump5.ch/?']
        cases = {'url': mirrors[0] + direct, 'urls': [mirrors[1] + direct, direct,
                 'https://example.test/other.webm']}
        self.assertEqual(stream._candidate_urls(cases), [direct, 'https://example.test/other.webm'])
        self.assertEqual(stream.video_key(mirrors[0] + direct), stream.video_key(direct))
        self.assertEqual(cases['url'], mirrors[0] + direct)
        for wrong in (direct.replace('twimg.com/', 'twimg.com.invalid/'),
                      direct.replace('twimg.com/', 'twimg.com@invalid.example/'),
                      direct.replace('.mp4', '.html'), 'https://example.test/video.mp4'):
            self.assertNotIn(wrong, stream._candidate_urls({'url': mirrors[0] + wrong}))

    def setUp(self):
        import sys,runpy
        from unittest.mock import Mock
        self.server=Mock(CFG={}, Handler=object)
        with patch.dict(sys.modules,server=self.server):
            self.worker=runpy.run_path(str(Path(__file__).resolve().parents[1]/'prepare_worker.py'))

    @staticmethod
    def _buffered_animation(blocks=1600):
        from PIL import Image
        out = io.BytesIO()
        a, b = (Image.new('RGB', (29, 31), c) for c in ('red', 'blue'))
        a.save(out, 'GIF', save_all=True, append_images=[b], duration=[70, 40], loop=0)
        # An application extension crosses several read boundaries and contains
        # apparent trailer bytes. Both frames and a real trailer are required.
        return (out.getvalue()[:-1] + b'!\xff\x0bKITBUFFER10' +
                (b'\xff' + b';' * 255) * blocks + b'\x00;')

    def test_cached_animation_requires_one_verified_handle_and_bounded_reads(self):
        data = self._buffered_animation()
        source = 'https://example.test/pic.gif?v=1'
        article = 'https://blog.livedoor.jp/love120331/archives/2010.html'
        cache = self.worker['cache_media']
        with tempfile.TemporaryDirectory() as tmp:
            db = store.ReadyStore(tmp)
            saved = db.save_asset(data, 'image/gif', source)
            target = db.asset_path(saved['path'])
            original = Path.open
            opened, sizes = [], []

            def watch(path, *args, **kwargs):
                fp = original(path, *args, **kwargs)
                if path == target:
                    opened.append(fp)
                    read = fp.read
                    def record(*args, **kwargs):
                        part = read(*args, **kwargs)
                        sizes.append(len(part))
                        return part
                    fp.read = record
                return fp

            with patch.dict(cache.__globals__, STORE=db), patch.object(Path, 'open', watch):
                hit = cache(source, 'image', article)
            self.assertEqual(hit, dict(saved, width=29, height=31))
            self.assertEqual(len(opened), 1)
            self.assertTrue(all(fp.closed for fp in opened))
            self.assertGreaterEqual(sum(sizes), len(data))
            self.assertLessEqual(max(sizes), 128 * 1024)
            self.assertLessEqual(sum(sizes), len(data)*2 + 4096)
            self.server.get_cached_or_fetch.assert_not_called()

    def test_cached_photo_and_inline_svg_do_not_read_a_second_full_copy(self):
        from PIL import Image
        cache = self.worker['cache_media']
        buf = io.BytesIO()
        Image.new('RGB', (701, 479)).save(buf, 'JPEG')
        self.server.get_cached_or_fetch.side_effect = AssertionError('unexpected media download')
        cases = [('https://example.test/preview.jpg', buf.getvalue(), 'image/jpeg', dict(width=701, height=479)),
                 ('data:image/svg+xml,%3Csvg%2F%3E', b'<svg/>', 'image/svg+xml', {})]
        with tempfile.TemporaryDirectory() as tmp:
            db = store.ReadyStore(tmp)
            for link, raw, mime, extra in cases:
                saved = db.save_asset(raw, mime, link)
                with patch.dict(cache.__globals__, STORE=db), patch.object(Path, 'read_bytes',
                        side_effect=AssertionError('whole-file read')):
                    self.assertEqual(cache(link, 'image'), dict(saved, **extra))
            self.server.get_cached_or_fetch.assert_not_called()

    def test_cached_truncated_gif_falls_back_and_preserves_other_claimants(self):
        cache = self.worker['cache_media']
        link = 'https://example.test/pic.gif'
        good = self._buffered_animation()
        self.server.get_cached_or_fetch.return_value = (good, {'content_type':'image/gif'}, False)
        with tempfile.TemporaryDirectory() as tmp:
            db = store.ReadyStore(tmp)
            tag = 'https://example.test/old'
            wrong = db.save_asset(good[:-70], 'image/gif', link, tag)
            other = db.save_asset(good[:-70], 'image/gif', link+'?old=1', tag)
            self.assertEqual(wrong, other)
            with patch.dict(cache.__globals__, STORE=db):
                hit = cache(link, 'image', 'https://example.test/new')
            self.assertEqual((hit['width'], hit['height']), (29, 31))
            self.assertNotEqual(hit['path'], wrong['path'])
            self.assertEqual(db.asset_path(wrong['path']).read_bytes(), good[:-70])
            self.assertEqual(db.known_asset(link+'?old=1'), other)
            self.assertEqual(db.known_asset(link)['path'], hit['path'])
            with db.connect() as c:
                claims = c.execute('SELECT article FROM asset_claims WHERE path=?', (wrong['path'],)).fetchall()
            self.assertEqual([r[0] for r in claims], [tag])
            self.server.get_cached_or_fetch.assert_called_once()

    def test_saved_heartlog_asset_still_requires_gif_signature_and_mime(self):
        from PIL import Image
        cache = self.worker['cache_media']
        article = 'https://blog.livedoor.jp/love120331/archives/42.html'
        still = io.BytesIO()
        Image.new('RGB', (12, 20)).save(still, 'JPEG')
        good = self._buffered_animation(2)
        self.server.get_cached_or_fetch.return_value = (good, {'content_type':'image/jpeg'}, False)
        with tempfile.TemporaryDirectory() as tmp:
            db = store.ReadyStore(tmp)
            for i, raw in enumerate((still.getvalue(), good)):
                source = f'https://example.test/cover{i}.GIF?item=198'
                db.save_asset(raw, 'image/jpeg', source)
                with db.connect() as c:
                    c.execute('UPDATE asset_sources SET kind=? WHERE url=?',
                              ('image/jpeg' if i else 'image/gif', source))
                with patch.dict(cache.__globals__, STORE=db):
                    hit = cache(source, 'image', article)
                self.assertEqual((hit['mime'],hit['width'],hit['height']), ('image/gif',29,31))
            self.assertEqual(self.server.get_cached_or_fetch.call_count, 2)

    def test_verified_file_replaced_during_header_check_is_not_a_hit(self):
        from PIL import Image
        import os
        source = 'https://example.test/photo.png'
        cache = self.worker['cache_media']
        buf = io.BytesIO()
        Image.new('RGB', (80, 45)).save(buf, 'PNG')
        original = buf.getvalue()
        self.server.get_cached_or_fetch.return_value = (original, {'content_type':'image/png'}, False)
        with tempfile.TemporaryDirectory() as tmp:
            db = store.ReadyStore(tmp)
            item = db.save_asset(original, 'image/png', source)
            path = db.asset_path(item['path'])
            replacement = Path(tmp)/'swap'
            replacement.write_bytes(b'X'*len(original))
            real = Image.open
            def swap(*args, **kwargs):
                if replacement.exists():
                    os.replace(replacement, path)
                return real(*args, **kwargs)
            with patch.dict(cache.__globals__, STORE=db), patch.object(Image, 'open', swap):
                hit = cache(source, 'image')
            self.assertEqual(hit, dict(item, width=80, height=45))
            self.assertEqual(path.read_bytes(), original)
            self.server.get_cached_or_fetch.assert_called_once()

    def test_failed_header_does_not_delete_a_concurrent_replacement(self):
        from PIL import Image
        old = io.BytesIO()
        new = io.BytesIO()
        Image.new('RGB', (20, 32)).save(old, 'PNG')
        Image.new('RGB', (40, 64)).save(new, 'PNG')
        source = 'https://example.test/swap.png'
        article = 'https://example.test/post'
        other = source + '?other=1'
        with tempfile.TemporaryDirectory() as tmp:
            db = store.ReadyStore(tmp)
            prior = db.save_asset(old.getvalue(), 'image/png', source)
            def change_mapping(stream, length, mime):
                self.assertEqual((stream.read(), length, mime), (old.getvalue(), len(old.getvalue()), 'image/png'))
                # Another owner changes this source and renews the first claim.
                later = store.ReadyStore(tmp)
                later.save_asset(new.getvalue(), 'image/png', source, article)
                later.save_asset(old.getvalue(), 'image/png', other, article)
                return None
            with patch.object(store.time, 'time', return_value=1234.0) as now:
                def later(*args):
                    now.return_value = 1235.0
                    return change_mapping(*args)
                self.assertIsNone(db.known_asset(source, article, inspect_image=later))
            current = db.known_asset(source)
            self.assertNotEqual(current['path'], prior['path'])
            self.assertEqual(db.known_asset(other), prior)
            with db.connect() as c:
                paths = {r[0] for r in c.execute('SELECT path FROM asset_claims WHERE article=?', (article,))}
            self.assertEqual(paths, {prior['path'], current['path']})

    def test_all_gif_block_boundaries_across_read_window(self):
        check = self.worker['_validate_image_bytes']
        base = self._buffered_animation(0)
        # Move the extension header, size, payload terminator and trailer
        # across the read window without altering any image or palette.
        prefix = base[:base.rindex(b'!\xff\x0bKITBUFFER10')]
        for offset in range(-20, 3):
            length = 128 * 1024 + offset - len(prefix)
            blocks, pad = divmod(length-3, 256)
            payload = b'!\xfe' + (b'\xff'+b';'*255)*blocks + b'\x00' + bytes(pad)
            tail = b'!\xff\x0bKITBUFFER10\x03;;;\x00;'
            valid = prefix + payload + tail
            with self.subTest(offset=offset):
                self.assertEqual(check(valid, 'image/gif'), (29, 31))
                for bad in (valid[:-1], valid[:-3], valid[:-5]+b'\xff;'):
                    with self.assertRaises(ValueError):
                        check(bad, 'image/gif')

    def test_rejected_large_file_is_not_trusted_even_with_matching_dimensions(self):
        cache = self.worker['cache_media']
        source = 'https://example.test/photo.gif'
        body = self._buffered_animation()
        self.server.get_cached_or_fetch.return_value = (body, {'content_type':'image/gif'}, False)
        with tempfile.TemporaryDirectory() as tmp:
            db = store.ReadyStore(tmp)
            saved = db.save_asset(body, 'image/gif', source)
            disk = db.asset_path(saved['path'])
            changed = body[:200000]+b'X'+body[200001:]
            self.assertNotEqual(body, changed)
            self.assertEqual(self.worker['_validate_image_bytes'](changed, 'image/gif'), (29, 31))
            disk.write_bytes(changed)
            with patch.dict(cache.__globals__, STORE=db):
                hit = cache(source, 'image')
            self.assertEqual(hit, dict(saved, width=29, height=31))
            self.assertEqual(disk.read_bytes(), body)
            self.server.get_cached_or_fetch.assert_called_once()

    def test_second_frame_must_be_complete_even_when_first_frame_decodes(self):
        from PIL import Image
        data = io.BytesIO()
        frames = [Image.new('RGB',(28,18),color) for color in ('red','green')]
        frames[0].save(data, format='GIF', save_all=True, append_images=frames[1:],
                       duration=[40,80], loop=0, comment=b'not;a;trailer;')
        check = self.worker['_validate_image_bytes']
        full = data.getvalue()
        for valid in (full,full+b'\0\0'):
            self.assertEqual(check(valid,'image/gif',external=True),(28,18))
        for damaged in (full[:-1],full[:-5],full[:-10]+b';'):
            with self.subTest(length=len(damaged)),self.assertRaises(ValueError):
                check(damaged,'image/gif',external=True)

    def test_heartlog_first_response_cannot_substitute_a_jpeg_poster(self):
        from PIL import Image
        cache = self.worker['cache_media']
        photo = io.BytesIO()
        Image.new('RGB',(161,81)).save(photo,format='JPEG')
        animated = io.BytesIO()
        Image.new('P',(60,48)).save(animated,format='GIF')
        source = 'https://example.test/animation.GIF?z=1'
        article = 'https://blog.livedoor.jp/love120331/archives/123.html'
        fetch = self.server.get_cached_or_fetch
        fetch.side_effect = [(photo.getvalue(),{'content_type':'image/jpeg'},True),
                             (animated.getvalue(),{'content_type':'image/jpeg'},False)]
        with tempfile.TemporaryDirectory() as tmp,patch.dict(cache.__globals__,STORE=store.ReadyStore(tmp)):
            good = cache(source,'image',article)
            self.assertEqual((good['mime'],good['width'],good['height']),('image/gif',60,48))
            self.assertEqual([c.kwargs['force'] for c in fetch.call_args_list],[False,True])
            self.assertEqual(cache(source,'image',article)['path'],good['path'])
            self.assertEqual(fetch.call_count,2)
            self.server.invalidate_cache.assert_called_once_with(source)

    def test_verified_removal_retries_once_and_never_accepts_the_error_image(self):
        from PIL import Image
        cache = self.worker['cache_media']
        payload = io.BytesIO()
        Image.new('RGB',(161,81),'green').save(payload,format='PNG')
        link = 'https://i.imgur.com/example.png'
        body = payload.getvalue()
        fetch = self.server.get_cached_or_fetch
        fetch.return_value = body,{'content_type':'image/png'},True
        with tempfile.TemporaryDirectory() as tmp,patch.dict(cache.__globals__,STORE=store.ReadyStore(tmp)):
            original = cache(link,'image')
            self.assertEqual(original['width'],161)
            fetch.reset_mock()
            with patch.dict(cache.__globals__, REMOVED_IMAGE_BYTES=len(body),
                            REMOVED_IMAGE_SHA256=hashlib.sha256(body).hexdigest()):
                with self.assertRaisesRegex(ValueError,'Imgur'):
                    cache(link,'image')
                self.assertEqual([c.kwargs['force'] for c in fetch.call_args_list],[False,True])
                self.assertEqual(self.server.invalidate_cache.call_count,2)
                db = cache.__globals__['STORE']
                self.assertFalse(db.known_asset(link))
                self.assertTrue(db.asset_path(original['path']).is_file())

    def test_size_reuses_validated_headers_and_recognizes_camera_rotation(self):
        from PIL import Image
        check=self.worker['_validate_image_bytes']
        for fmt,rotated in [('JPEG',True),('GIF',False),('PNG',False),('WEBP',False)]:
            with self.subTest(fmt=fmt):
                im=Image.new('RGB',(210,120))
                exif=Image.Exif()
                exif[274]=6
                data=io.BytesIO()
                im.save(data,format=fmt,**({'exif':exif} if rotated else {}))
                self.assertEqual(check(data.getvalue(),'image/'+fmt.lower(),external=True),
                                 (120,210) if rotated else (210,120))
        self.assertIsNone(check(b'<svg></svg>','image/svg+xml'))

    def test_size_survives_local_reuse_without_additional_asset_download(self):
        from PIL import Image
        data=io.BytesIO()
        Image.new('RGB',(184,451)).save(data,format='PNG')
        url='https://example.test/picture.png'
        self.server.get_cached_or_fetch.return_value=(data.getvalue(),{'content_type':'image/png'},False)
        self.server.CFG={'max_cache_gb':3}
        cache=self.worker['cache_media']
        with tempfile.TemporaryDirectory() as tmp, patch.dict(cache.__globals__,STORE=store.ReadyStore(tmp)):
            first=cache(url,'image')
            second=cache(url,'image')
            self.assertEqual(first['path'],second['path'])
            for item in (first,second):
                self.assertEqual((item.get('width'),item.get('height')),(184,451))
            self.server.get_cached_or_fetch.assert_called_once()
            self.server.invalidate_cache.assert_not_called()

    def test_tracking_pixel_is_not_a_successful_remote_photo(self):
        from PIL import Image
        check=self.worker['_validate_image_bytes']
        for w,h in [(1,1),(2,2),(480,2),(2,320),(640,360)]:
            b=io.BytesIO()
            Image.new('RGB',(w,h)).save(b,format='PNG')
            check(b.getvalue(),'image/png')
            if max(w,h)<=2:
                with self.assertRaisesRegex(ValueError,'プレースホルダー'):
                    check(b.getvalue(),'image/png',external=True)
            else:
                check(b.getvalue(),'image/png',external=True)

    def test_reader_supplement_refresh_is_same_article_and_limited_to_known_routes(self):
        policy=self.worker['_feedback_dependency']
        main='https://alfalfalfa.com/articles/25.html'
        api='https://alfalfalfa.com/archives/25/comment.json?p='
        for n in (1,2,10,11):
            self.assertTrue(policy(api+str(n),main))
        self.assertTrue(policy('https://alfalfalfa.com/articles/41.html',main))
        self.assertTrue(policy('http://onecall2ch.com/archives/5/comment.json?p=2','http://onecall2ch.com/archives/5.html'))
        self.assertTrue(policy('https://crx7601.com/comments/12/','https://crx7601.com/archives/12/'))
        self.assertTrue(policy('https://waranote.livedoor.biz/lite/archives/34/comments/1408642/?p=12',
                               'https://waranote.livedoor.biz/archives/34.html'))
        for address in (api+'0',api+'12',api+'1&n=2',api+'1#foo',api.replace('/25/','/22/')+'1',
                        api.replace('https:','http:')+'1',api.replace('.com/','.com:443/')+'1',
                        api.replace('://','://user@')+'1',api.replace('alfalfalfa','example')+'1',
                        'https://alfalfalfa.com/articles/41.html?test=1',main,'https://[bad'):
            self.assertFalse(policy(address,main))
        self.assertFalse(policy('https://example.test/archives/7/comment.json?p=1','https://example.test/archives/7.html'))

    def test_worker_reader_proxy_shares_a_concurrent_fetch_without_reclassifying_stale(self):
        import urllib.parse
        from unittest.mock import Mock
        api='https://toushichannel.net/archives/23/comment.json?p=1'
        self.server.get_meta.return_value=None
        self.server.FEED_HINT_RE.search.return_value=None
        for ref,expected,state,response in [('23',True,'HIT','FRESH'),('30',False,'HIT','HIT'),
                                            ('23',True,'STALE','STALE'),('23',True,'MISS','MISS')]:
            h=Mock()
            h.wfile=io.BytesIO()
            self.server.get_cached_or_fetch.return_value=(b'{}',{'content_type':'application/json'},state)
            query=urllib.parse.urlencode(dict(force='1',url=api,referer='https://toushichannel.net/archives/'+ref+'.html'))
            self.worker['PreparationHandler'].api_proxy(h,urllib.parse.urlsplit('/api/proxy?'+query))
            self.assertEqual(self.server.get_cached_or_fetch.call_args.kwargs['force'],expected)
            h.send_header.assert_any_call('X-RPi-Cache',response)
            self.assertEqual(h.wfile.getvalue(),b'{}')
            h._json.assert_not_called()
        self.assertEqual(self.server.get_cached_or_fetch.call_count,4)

    def test_only_reprepared_articles_request_fresh_reader_dependencies(self):
        from unittest.mock import Mock
        browser=Mock()
        article=dict(link='https://ayacnews2nd.com/archives/10.html',source='例')
        for retry in (False,True):
            self.worker['Browser'].prepare(browser,dict(article,_force_article_refresh=retry))
            self.assertEqual('&refreshFeedback=1' in browser.run.call_args.args[0],retry)
        self.assertEqual(browser.run.call_count,2)

    def test_refresh_outage_leaves_last_good_raw_in_place(self):
        self.server.get_cached_or_fetch.side_effect=TimeoutError('origin')
        with self.assertRaises(self.worker['PreparationStageError']) as raised:
            self.worker['_prepare_claimed_job'](None,dict(link='https://example.test/article',_force_article_refresh=True))
        self.assertEqual(raised.exception.stage,'原文の再取得')
        self.assertIsInstance(raised.exception.original,TimeoutError)
        self.assertIs(raised.exception.__cause__,raised.exception.original)
        self.server.get_cached_or_fetch.assert_called_once_with('https://example.test/article',force=True,timeout=25)
        self.server.invalidate_cache.assert_not_called()

    def test_discovery_diagnostics_are_bounded_and_exclude_raw_urls(self):
        health = self.worker['_publisher_issues']
        issue = dict(source=23, channel='rss', reason='upstream_404')
        items = [{**issue,'url':'https://example.test'}, None, {**issue,'source':0},
                 {**issue,'source':True},{**issue,'source':68}, {**issue,'channel':'unknown'},
                 {**issue,'reason':'upstream_403 https://example.test'}]
        self.assertEqual(health(dict(feedTotal=67, publisherIssues=items)), [issue])
        self.assertEqual(health({}), [])
        self.assertEqual(len(health(dict(feedTotal=67, publisherIssues=[issue]*80))), 69)

    def test_broken_feeds_use_bounded_publisher_probes_then_resume(self):
        probe=self.worker['_listing_probe']
        for source in (23,45,60):
            for reason in ('tls','timeout','upstream_404','empty','no_articles'):
                failed=dict(feedTotal=67,publisherIssues=[dict(source=source,channel='rss',reason=reason)])
                self.assertEqual([x for i in range(3) if (x:=probe(failed,i*2))],[source])
        for reason in ('upstream_403','upstream_429','listing_probe','stale','redirect','parked'):
            self.assertFalse(any(probe(dict(feedTotal=67,publisherIssues=[dict(source=23,channel='rss',reason=reason)]),i*2) for i in range(3)))
        blocked=dict(feedTotal=67,publisherIssues=[dict(source=23,channel='rss',reason='timeout'),
                                                  dict(source=23,channel='listing',reason='parked')])
        self.assertFalse(probe(blocked,0))
        from unittest.mock import Mock
        browser=Mock()
        self.worker['Browser'].discover(browser,0,23)
        browser.run.assert_called_once_with('/index.html?worker=1','return await fetchFullFastSet(0,23);','discovery')
        self.assertFalse(probe(None,0))
        self.assertFalse(probe(dict(feedTotal=67,publisherIssues=[]),0))

    def test_listing_rotation_is_scoped_to_worker_discovery(self):
        from unittest.mock import Mock
        browser=Mock()
        self.worker['Browser'].discover(browser,66)
        browser.run.assert_called_once_with('/index.html?worker=1','return await fetchFullFastSet(66);','discovery')

    def test_stale_raw_is_not_a_successful_origin_refresh(self):
        self.server.get_cached_or_fetch.return_value=(b'old',{},'STALE')
        with self.assertRaisesRegex(self.worker['PreparationStageError'],'古い原文'):
            self.worker['_prepare_claimed_job'](None,dict(link='https://example.test/article',_force_article_refresh=True))
        self.server.invalidate_cache.assert_not_called()
