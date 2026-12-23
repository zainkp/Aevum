import type { Session, User } from '@supabase/supabase-js';
import { createContext, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import {
  isSupabaseConfigured,
  supabase,
  SUPABASE_CONFIG_ERROR_MESSAGE,
} from '../lib/supabase';
import { getPendingEmail, validateEmailChange } from '../utils/emailUtils';

export interface AuthenticatedUserProfile {
  id: string;
  email: string;
  pendingEmail: string | null;
  emailChangeSentAt: string | null;
  fullName: string;
  initials: string;
}

interface AuthResult {
  error: string | null;
}

interface SignUpResult extends AuthResult {
  needsEmailVerification: boolean;
}

export interface EmailUpdateResult extends AuthResult {
  pendingConfirmation: boolean;
  pendingEmail: string | null;
}

export interface RefreshUserResult extends AuthResult {
  emailChanged: boolean;
}

interface AuthContextValue {
  user: User | null;
  session: Session | null;
  profile: AuthenticatedUserProfile | null;
  loading: boolean;
  isConfigured: boolean;
  isPasswordRecovery: boolean;
  signIn: (email: string, password: string) => Promise<AuthResult>;
  signUp: (params: { fullName: string; email: string; password: string }) => Promise<SignUpResult>;
  requestPasswordReset: (email: string) => Promise<AuthResult>;
  updatePassword: (newPassword: string) => Promise<AuthResult>;
  updateEmail: (newEmail: string) => Promise<EmailUpdateResult>;
  refreshUser: () => Promise<RefreshUserResult>;
  signOut: () => Promise<AuthResult>;
}

const AuthContext = createContext<AuthContextValue | null>(null);

function deriveInitials(nameOrEmail: string): string {
  const cleaned = nameOrEmail.trim();
  if (!cleaned) return 'AE';
  const parts = cleaned.split(/\s+/).filter(Boolean);
  if (parts.length >= 2) {
    return `${parts[0][0]}${parts[parts.length - 1][0]}`.toUpperCase();
  }
  const localPart = cleaned.split('@')[0] || cleaned;
  return localPart.slice(0, 2).toUpperCase();
}

function buildUserProfile(user: User | null): AuthenticatedUserProfile | null {
  if (!user) return null;
  const metaName =
    typeof user.user_metadata?.full_name === 'string' ? user.user_metadata.full_name.trim() : '';
  const email = user.email ?? '';
  const pendingEmail = getPendingEmail(user);
  const emailChangeSentAt =
    pendingEmail && typeof user.email_change_sent_at === 'string'
      ? user.email_change_sent_at
      : null;
  const fallbackName = email ? email.split('@')[0] : 'Account';
  const fullName = metaName || fallbackName;
  return {
    id: user.id,
    email,
    pendingEmail,
    emailChangeSentAt,
    fullName,
    initials: deriveInitials(metaName || email),
  };
}

async function syncConfirmedProfileEmail(userId: string, confirmedEmail: string): Promise<void> {
  if (!supabase || !userId || !confirmedEmail.trim()) return;
  try {
    // Only invoked after Supabase Auth confirms the new email. Never write unconfirmed new_email.
    await supabase
      .from('profiles')
      .update({
        email: confirmedEmail.trim(),
        updated_at: new Date().toISOString(),
      })
      .eq('id', userId)
      .neq('email', confirmedEmail.trim());
  } catch {
    // Best-effort sync; auth.users remains the authoritative identity record.
  }
}

export function AuthProvider({ children }: { children: ReactNode }) {
  const [session, setSession] = useState<Session | null>(null);
  const user = session?.user ?? null;
  const [loading, setLoading] = useState<boolean>(isSupabaseConfigured);
  const [isPasswordRecovery, setIsPasswordRecovery] = useState(false);

  const sessionRef = useRef<Session | null>(null);
  sessionRef.current = session;
  const lastConfirmedIdentityRef = useRef<{ id: string; email: string } | null>(null);

  useEffect(() => {
    if (!supabase) {
      setLoading(false);
      return;
    }

    let isMounted = true;

    // INITIAL_SESSION and subsequent changes share one source of truth.
    const {
      data: { subscription },
    } = supabase.auth.onAuthStateChange((event, nextSession) => {
      if (!isMounted) return;
      const nextUser = nextSession?.user ?? null;
      if (nextUser) {
        const nextEmail = nextUser.email?.trim() ?? '';
        const prev = lastConfirmedIdentityRef.current;
        if (
          prev &&
          prev.id === nextUser.id &&
          nextEmail &&
          prev.email.toLowerCase() !== nextEmail.toLowerCase() &&
          !getPendingEmail(nextUser)
        ) {
          void syncConfirmedProfileEmail(nextUser.id, nextEmail);
        }
        lastConfirmedIdentityRef.current = { id: nextUser.id, email: nextEmail };
      } else {
        lastConfirmedIdentityRef.current = null;
      }

      sessionRef.current = nextSession ?? null;
      setSession(nextSession ?? null);

      if (event === 'PASSWORD_RECOVERY') {
        setIsPasswordRecovery(true);
      } else if (event === 'SIGNED_OUT') {
        setIsPasswordRecovery(false);
      }

      setLoading(false);
    });

    return () => {
      isMounted = false;
      subscription.unsubscribe();
    };
  }, []);

  const signIn = async (email: string, password: string): Promise<AuthResult> => {
    if (!supabase) return { error: SUPABASE_CONFIG_ERROR_MESSAGE };
    const { error } = await supabase.auth.signInWithPassword({
      email: email.trim(),
      password,
    });
    return { error: error ? error.message : null };
  };

  const signUp = async ({
    fullName,
    email,
    password,
  }: {
    fullName: string;
    email: string;
    password: string;
  }): Promise<SignUpResult> => {
    if (!supabase) {
      return { error: SUPABASE_CONFIG_ERROR_MESSAGE, needsEmailVerification: false };
    }
    const { data, error } = await supabase.auth.signUp({
      email: email.trim(),
      password,
      options: {
        data: {
          full_name: fullName.trim(),
        },
        emailRedirectTo: `${window.location.origin}/login`,
      },
    });
    if (error) {
      return { error: error.message, needsEmailVerification: false };
    }
    const needsEmailVerification = Boolean(data.user && !data.session);
    return { error: null, needsEmailVerification };
  };

  const requestPasswordReset = async (email: string): Promise<AuthResult> => {
    if (!supabase) return { error: SUPABASE_CONFIG_ERROR_MESSAGE };
    const { error } = await supabase.auth.resetPasswordForEmail(email.trim(), {
      redirectTo: `${window.location.origin}/reset-password`,
    });
    return { error: error ? error.message : null };
  };

  const updatePassword = async (newPassword: string): Promise<AuthResult> => {
    if (!supabase) return { error: SUPABASE_CONFIG_ERROR_MESSAGE };
    const { error } = await supabase.auth.updateUser({
      password: newPassword,
    });
    if (!error) {
      setIsPasswordRecovery(false);
    }
    return { error: error ? error.message : null };
  };

  const updateEmail = async (newEmail: string): Promise<EmailUpdateResult> => {
    if (!supabase) {
      return {
        error: SUPABASE_CONFIG_ERROR_MESSAGE,
        pendingConfirmation: false,
        pendingEmail: null,
      };
    }
    const activeUser = sessionRef.current?.user;
    if (!activeUser) {
      return {
        error: 'You must be signed in to change your email address.',
        pendingConfirmation: false,
        pendingEmail: null,
      };
    }

    const currentEmail = activeUser.email ?? '';
    const validation = validateEmailChange(currentEmail, newEmail);
    if (!validation.valid) {
      return {
        error: validation.error,
        pendingConfirmation: false,
        pendingEmail: null,
      };
    }

    const { data, error } = await supabase.auth.updateUser(
      { email: validation.normalized },
      { emailRedirectTo: `${window.location.origin}/recovery#account-email` }
    );
    if (error) {
      return {
        error: error.message,
        pendingConfirmation: false,
        pendingEmail: null,
      };
    }

    const updatedUser = data.user;
    const confirmedEmail = updatedUser?.email?.trim() ?? currentEmail;
    const pendingEmail = getPendingEmail(updatedUser);
    const updatedImmediately =
      !pendingEmail &&
      confirmedEmail.toLowerCase() === validation.normalized.toLowerCase();

    if (updatedUser && sessionRef.current?.user.id === updatedUser.id) {
      setSession((prev) =>
        prev && prev.user.id === updatedUser.id ? { ...prev, user: updatedUser } : prev
      );
    }

    if (updatedImmediately) {
      lastConfirmedIdentityRef.current = { id: activeUser.id, email: confirmedEmail };
      void syncConfirmedProfileEmail(activeUser.id, confirmedEmail);
      return { error: null, pendingConfirmation: false, pendingEmail: null };
    }

    return {
      error: null,
      pendingConfirmation: true,
      pendingEmail: pendingEmail ?? validation.normalized,
    };
  };

  const refreshUser = async (): Promise<RefreshUserResult> => {
    if (!supabase) return { error: SUPABASE_CONFIG_ERROR_MESSAGE, emailChanged: false };
    const prevUser = sessionRef.current?.user;
    const prevEmail = prevUser?.email?.trim().toLowerCase() ?? '';

    const { data, error } = await supabase.auth.getUser();
    if (error) {
      return { error: error.message, emailChanged: false };
    }
    const freshUser = data.user;
    if (!freshUser) {
      return { error: 'No active user session was found.', emailChanged: false };
    }

    const freshEmail = freshUser.email?.trim() ?? '';
    const emailChanged = Boolean(
      prevUser &&
        prevUser.id === freshUser.id &&
        prevEmail &&
        freshEmail.toLowerCase() !== prevEmail &&
        !getPendingEmail(freshUser)
    );

    if (emailChanged) {
      const refreshed = await supabase.auth.refreshSession();
      if (!refreshed.error && refreshed.data.session) {
        sessionRef.current = refreshed.data.session;
        setSession(refreshed.data.session);
        const confirmed = refreshed.data.session.user.email?.trim() ?? freshEmail;
        lastConfirmedIdentityRef.current = { id: freshUser.id, email: confirmed };
        void syncConfirmedProfileEmail(freshUser.id, confirmed);
        return { error: null, emailChanged: true };
      }
      lastConfirmedIdentityRef.current = { id: freshUser.id, email: freshEmail };
      void syncConfirmedProfileEmail(freshUser.id, freshEmail);
    }

    setSession((prev) =>
      prev && prev.user.id === freshUser.id ? { ...prev, user: freshUser } : prev
    );
    return { error: null, emailChanged };
  };

  const signOut = async (): Promise<AuthResult> => {
    if (!supabase) return { error: SUPABASE_CONFIG_ERROR_MESSAGE };
    const { error } = await supabase.auth.signOut();
    return { error: error ? error.message : null };
  };

  const profile = useMemo(() => buildUserProfile(user), [user]);

  return (
    <AuthContext.Provider
      value={{
        user,
        session,
        profile,
        loading,
        isConfigured: isSupabaseConfigured,
        isPasswordRecovery,
        signIn,
        signUp,
        requestPasswordReset,
        updatePassword,
        updateEmail,
        refreshUser,
        signOut,
      }}
    >
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth(): AuthContextValue {
  const ctx = useContext(AuthContext);
  if (!ctx) {
    throw new Error('useAuth must be used within an AuthProvider');
  }
  return ctx;
}
