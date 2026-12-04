import { create } from 'zustand';

export enum Role {
  OPERATOR = 'OPERATOR',
  SUPERVISOR = 'SUPERVISOR',
  ADMINISTRATOR = 'ADMINISTRATOR',
  ANALYST = 'ANALYST',
}

interface AuthState {
  isAuthenticated: boolean;
  userId: string;
  displayName: string;
  role: Role;
  login: (userId: string, role: Role, displayName?: string) => void;
  setRole: (role: Role) => void;
  logout: () => void;
}

export const useAuthStore = create<AuthState>((set) => ({
  isAuthenticated: true,
  userId: 'admin-lagos-01',
  displayName: 'Rydr Admin',
  role: Role.ADMINISTRATOR,
  login: (userId, role, displayName) =>
    set({ isAuthenticated: true, userId, role, displayName: displayName || userId }),
  setRole: (role) => set({ role }),
  logout: () => set({ isAuthenticated: false }),
}));

export function canPerformWriteAction(role: Role): boolean {
  return role === Role.ADMINISTRATOR || role === Role.SUPERVISOR;
}

export function canModifySettingsOrUsers(role: Role): boolean {
  return role === Role.ADMINISTRATOR;
}
