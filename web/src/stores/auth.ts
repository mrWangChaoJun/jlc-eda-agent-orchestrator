import { defineStore } from 'pinia';
import { apiFetch } from '@/api/client';

export interface AuthUser {
  userId: string;
  email: string;
  role: 'admin' | 'member';
}

interface AuthSession {
  token: string;
  user: AuthUser;
}

const TOKEN_KEY = 'jlc_agent_token';

export const useAuthStore = defineStore('auth', {
  state: () => ({
    token: localStorage.getItem(TOKEN_KEY) ?? '',
    user: null as AuthUser | null,
  }),
  getters: {
    isAuthenticated: (state): boolean => state.token.length > 0,
  },
  actions: {
    applySession(session: AuthSession): void {
      this.token = session.token;
      this.user = session.user;
      localStorage.setItem(TOKEN_KEY, session.token);
    },
    async login(email: string, password: string): Promise<void> {
      this.applySession(await apiFetch<AuthSession>('/auth/login', { method: 'POST', body: { email, password } }));
    },
    async register(email: string, password: string): Promise<void> {
      this.applySession(await apiFetch<AuthSession>('/auth/register', { method: 'POST', body: { email, password } }));
    },
    async fetchMe(): Promise<void> {
      if (!this.token) return;
      this.user = await apiFetch<AuthUser>('/auth/me', { token: this.token });
    },
    logout(): void {
      this.token = '';
      this.user = null;
      localStorage.removeItem(TOKEN_KEY);
    },
  },
});
