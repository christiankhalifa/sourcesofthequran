// Where the dashboard's database lives. On this computer it uses the local Supabase (from `npx supabase start`);
// anywhere else it uses the hosted project. The publishable keys are safe in the browser:
// what each person can see and do is enforced by the database's row level security.
const local = ['127.0.0.1', 'localhost'].includes(location.hostname);
export const SUPABASE_URL = local ? 'http://127.0.0.1:54321' : 'https://uremteocuvzyurwfcbsw.supabase.co';
export const SUPABASE_KEY = local ? 'sb_publishable_ACJWlzQHlZjBrEguHvfOxg_3BJgxAaH' : 'sb_publishable_4vxOON9mr48A_j4rn4DEJA_iRi5fJGL';
// The public half of the key that signs push notifications. Safe in the browser; the private half lives only in the Edge Function's secrets.
export const PUSH_KEY = 'BH4x-G2vBSw_M2jqSDCsZziA1qlX_3Stsvn6DxjfInVKUvTwqmrOn1BkCEib-38nPyEeJKjipyFiK7iNRDm4lss';
