import type { UserSavedQuery } from './firebase';

// Static build adapter for SQL bookmarks. No remote authentication or database.
const key = 'crickazz.queries.v1';
const guest = { uid: 'browser' };
export const auth = { currentUser: guest };

export function subscribeToAuth(onChange: (user: typeof guest) => void) {
  onChange(guest);
  return () => {};
}

export async function signInWithGoogle() { return null; }
export async function logOut() {}

export async function getUserSavedQueries(): Promise<UserSavedQuery[]> {
  const saved = JSON.parse(localStorage.getItem(key) ?? '[]');
  return Array.isArray(saved) ? saved : [];
}

export async function saveUserQuery(query: Omit<UserSavedQuery, 'id' | 'createdAt'>) {
  const id = crypto.randomUUID();
  const saved = await getUserSavedQueries();
  saved.unshift({ ...query, id, createdAt: new Date().toISOString() });
  localStorage.setItem(key, JSON.stringify(saved));
  return id;
}

export async function deleteUserSavedQuery(_user: string, id: string) {
  const saved = await getUserSavedQueries();
  localStorage.setItem(key, JSON.stringify(saved.filter(item => item.id !== id)));
}
