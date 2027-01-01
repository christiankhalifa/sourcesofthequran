-- Reference data. Content and sample people are loaded by tools/import.js and tools/seed-users.js.
insert into languages (code, name, rtl) values
  ('ar','Arabic',true),('bn','Bengali',false),('prs','Dari',true),('nl','Dutch',false),('fa','Farsi',true),('fr','French',false),
  ('de','German',false),('el','Greek',false),('ha','Hausa',false),('he','Hebrew',true),('hi','Hindi',false),('ig','Igbo',false),
  ('id','Indonesian',false),('ms','Malay',false),('ml','Malayalam',false),('zh','Mandarin',false),('mrw','Maranao',false),
  ('pt','Portuguese',false),('ru','Russian',false),('es','Spanish',false),('ta','Tamil',false),('tr','Turkish',false),
  ('ur','Urdu',true),('uz','Uzbek',false);

insert into roles (key, name) values
  ('admin','Admin'),('head','Head of Modern Languages'),('ancient','Head of Ancient Languages'),('lead','Language lead'),('translator','Translator'),
  ('proofreader','Proofreader'),('researcher','Researcher'),('web','Web team'),('viewer','Viewer');

insert into role_perms (role, perm)
select 'admin', p from unnest(array['accounts','overview','assign','english','translate','proofread','publish','people','roles','languages',
  'tickets','ticketsAll','motifs','motifEdit','sheets','sheetsEdit','announce','log']) p
union all select r, p from unnest(array['head','ancient']) r, unnest(array['overview','assign','translate','proofread','people','languages','motifs','tickets','ticketsAll','sheets','sheetsEdit','announce','log']) p
union all select 'lead', p from unnest(array['overview','assign','translate','proofread','tickets','sheets','sheetsEdit']) p
union all select 'translator', p from unnest(array['translate','tickets','sheets']) p
union all select 'proofreader', p from unnest(array['proofread','tickets']) p
union all select 'researcher', p from unnest(array['overview','english','motifs','motifEdit','tickets','sheets','sheetsEdit']) p
union all select 'web', p from unnest(array['overview','motifs','tickets','ticketsAll']) p
union all select 'viewer', 'overview';

-- Bible versions known so far (as of 2026-12-16), and Mary's goal: the website in 10 languages by March 2027.
insert into bible_versions (lang, name, year, copyright, permission, online, notes) values
  ('ar', 'Van Dyck', '1865', '', 'public', 'yes', 'Listed on Bible in Every Language, with NAV.'),
  ('pt', 'BÍBLIA para todos, Interconfessional Translation', '1993, 2009',
   'Bible quotations taken from a BÍBLIA para todos [The Bible for Everyone], Interconfessional Translation. Copyright © 1993, 2009 Sociedade Bíblica de Portugal. Used with permission.',
   'granted', 'unknown', 'Is it online in a format the website can link to? Sharu or Tom is checking.'),
  ('ur', '', '', '', 'unknown', 'no', 'Missing on Bible in Every Language.'),
  ('el', '', '', '', 'unknown', 'no', 'Missing on Bible in Every Language.');
insert into settings (key, value) values ('site_goal', '{"date": "2027-03-31", "count": 10}');
-- Mary, 16 Dec 2026: the ten website languages for March are these nine plus English
update languages set on_website = true where code in ('ar', 'fr', 'de', 'el', 'ms', 'ml', 'pt', 'ru', 'ur');
