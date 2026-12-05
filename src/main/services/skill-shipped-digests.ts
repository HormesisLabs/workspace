/**
 * G2a A6 (357 pre-release): the SHA-256 of every SKILL.md Workspace ever bundled (`resources/skill/SKILL.md` in every
 * commit on every branch as of 3 Dec 2026, 33 versions). An install made before the skill ledger (`claude-skill-sync.ts`)
 * has no record of what Workspace wrote, so a copy whose bytes are one of these is Workspace's and may be refreshed or
 * removed; any other copy is the user's (edited) and stays. Frozen: from this version on, the ledger records each write,
 * so a later SKILL.md change needs no line here.
 *
 * Made with:
 *   for c in $(git log --all --format=%H -- resources/skill/SKILL.md); do
 *     git cat-file -p "${c}:resources/skill/SKILL.md" | shasum -a 256 | cut -c1-64; done | sort -u
 */
export const SHIPPED_SKILL_DIGESTS: ReadonlySet<string> = new Set([
  '087303653595334fb4ceb34e79c65165309e04d0257ad411244de855e67f9c74',
  '0a95aacf872c51cd7130cd1bed207145744d7ec9741212e4dc9fec23121b1c20',
  '18318874e541c310ed06b1d6708d687211ab992e5722469494cc44d1e08b446e',
  '19f75f96b5c94e64a92676fa2c0347b0301ec211d5b73246daacefb348bb6033',
  '2ac690cf2c07b908c25f07de384abedfb19540eddfa6dc0464c3bf9b36d76e01',
  '2bea6d0074a0d8e32cee9fcd6fc476310b9e7c17dd6946ed8a4bc74b767876f3',
  '312ed01d7eb86916604bb51a202183426dfab3d47c1ffe8c95188cbaad5631fd',
  '34e56590de255f922ad2dbe5c4346253acdab76faa11be0074425b96a9c6abe6',
  '37900a83ae689877d4fdabfd9392065c28e1677b4217174e0544aac96d1eabfc',
  '38e42790b8dd4bce0d3141755bb72e75449fe8571156cd82708a30eaec844dcb',
  '390fba96e52492d90ccbb1e3d7dd984130e2380a332c6b9ec1b09203fbea70d4',
  '3a2c1ca630408b9e33d1398275c9dbc4a6b57e6c6dd9a7b34800ba47a2b3b08b',
  '3b9ec84fedd339ff58282cc27ab54edcab2b32c9c4eb960f7d9f1b82b44c950e',
  '3e3ea92367d82043db619fbdff74d891644afafea94417d18b7164cc56894a78',
  '43c9c3d5fca6350d39dd1514ee2251cf2944a70ff92e5327fea9a5efc2b36da9',
  '4bf29dbd3bdcf0082c17b0c3acf8cd13ab9065c941e24853077b34f04a479701',
  '4cdf572b550ebf33b35b4b0861c8f154d62e7ea56049d9d08351afecdb3d10e9',
  '5ed388bc97a208a4abce14c7e14f875d57f97d6eef337a01565ceee834afdff5',
  '6917430a51616f7f7975db0fd969b9568fc1f4535372f46a1c634ac3d8a6e500',
  '69dcf7fe8372cf67e255c085b147e6a971163f8264aae0cec166de1f671ff3e3',
  '703a08132dadaba3bcbd200f6989ea0794c2da924781b7c8e18ad487563fab83',
  '7ac15f3e32a944a6cd7b827927b05ec96b36a0332d5c98098d0c19c1e550859c',
  '8e45f77a9a51a7c6b20ac4f4a876e49349e99e85412df8910dcbd489e6c605e5',
  '8e53eae3809bab4d77e6c16576666611f42eb8d600bad30695d1afcaf8ecc1e9',
  '92ed90c8e0597cb5e6f3f62cd9fe31858de192e07e00351aec504d3112dfb150',
  '9c93a685b82f2885d5cfd19030076aad918865b958dbbdd08a2394c94614ad97',
  '9d380a250fcd1f2e73cb87e96826e621d69ebd363c3cceffa2499db8a5c51da5',
  '9d93667f26363df61c370ac63ef952a60402c7fad5a77a2f668f094f49e0ef50',
  'b070361cdfeaa9e1e62ee44d1dfa2f9f69e522d3d9690fab646d41b0eee0fd3b',
  'bd981d52cab54a56b494fd34f52d1fb0c77b6e384f4d2ee071cadb8754481a35',
  'e7ce19bca773ef15d05f1ceadbbb93aab92cd1a5caded6bdca4dd6ad49c4b799',
  'e9f12a6e49f9eeca6442d2dbdef333014a487569ce93bd48d206b518572806d9',
  'f88ca44db8fb5b46793dc5f0dd3a4a574f18eb70586dc0d3544697d288a59b2b',
])
