'use client';

import { useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import {
  CalendarDays,
  KeyRound,
  Loader2,
  Mail,
  Phone,
  ShieldCheck,
  UserRound,
} from 'lucide-react';
import { toast } from 'sonner';
import { DirectoryHeader } from '@/components/directory/directory-header';
import { BrandMark } from '@/components/brand';
import { PasswordMeter } from '@/components/auth/password-meter';
import { PasswordMatchHint } from '@/components/users/user-admin';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { api, ApiError } from '@/lib/api';
import { useAuth } from '@/lib/auth-context';
import { cn, initials } from '@/lib/utils';

export default function ProfilePage() {
  const router = useRouter();
  const { user, status, isAdmin, refreshUser, logout } = useAuth();

  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [mobile, setMobile] = useState('');
  const [savingProfile, setSavingProfile] = useState(false);

  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [savingPassword, setSavingPassword] = useState(false);

  useEffect(() => {
    if (status === 'anonymous') router.replace('/login');
  }, [status, router]);

  useEffect(() => {
    if (user) {
      setName(user.name);
      setEmail(user.email);
      setMobile(user.mobile);
    }
  }, [user]);

  if (status === 'loading' || !user) {
    return (
      <div className="app-canvas grain grid h-[100dvh] place-items-center">
        <div className="flex flex-col items-center gap-4">
          <BrandMark className="size-12" />
          <p className="flex items-center gap-2 text-[11px] font-semibold uppercase tracking-[0.18em] text-muted-foreground">
            <Loader2 className="size-3.5 animate-spin" />
            Loading profile
          </p>
        </div>
      </div>
    );
  }

  async function saveProfile(event: React.FormEvent) {
    event.preventDefault();
    setSavingProfile(true);
    try {
      await api.updateProfile({ name: name.trim(), email: email.trim(), mobile: mobile.trim() });
      await refreshUser();
      toast.success('Profile updated');
    } catch (err) {
      toast.error(err instanceof ApiError ? err.message : 'Could not update profile');
    } finally {
      setSavingProfile(false);
    }
  }

  async function savePassword(event: React.FormEvent) {
    event.preventDefault();
    if (newPassword !== confirmPassword) {
      toast.error('New passwords do not match');
      return;
    }
    setSavingPassword(true);
    try {
      await api.changePassword({ currentPassword, newPassword });
      toast.success('Password updated — sign in again');
      await logout();
      router.replace('/login');
    } catch (err) {
      toast.error(err instanceof ApiError ? err.message : 'Could not change password');
      setSavingPassword(false);
    }
  }

  const passwordMismatch = confirmPassword.length > 0 && newPassword !== confirmPassword;

  return (
    <div className="app-canvas grain min-h-[100dvh] w-full p-2 sm:p-4">
      <div className="flex min-h-[calc(100dvh-1rem)] w-full flex-col gap-5 rounded-[22px] app-shell p-4 sm:rounded-[30px] sm:p-6 lg:p-8">
        <DirectoryHeader />

        <main className="flex-1 space-y-5">
          <section className="anim-rise relative overflow-hidden rounded-3xl border border-white/60 bg-gradient-to-br from-white/55 via-white/30 to-transparent p-5 sm:p-8 dark:border-white/[0.07] dark:from-white/[0.06] dark:via-white/[0.02]">
            <div className="pointer-events-none absolute -right-24 -top-24 size-64 rounded-full bg-teal-400/15 blur-3xl dark:bg-teal-400/10" />

            <div className="relative flex flex-col gap-6 sm:flex-row sm:items-center">
              <span
                className={cn(
                  'grid size-20 shrink-0 place-items-center rounded-3xl text-2xl font-bold shadow-lg',
                  isAdmin
                    ? 'bg-gradient-to-br from-amber-300 to-orange-400 text-amber-950'
                    : 'bg-gradient-to-br from-sky-300 to-cyan-400 text-sky-950',
                )}
              >
                {initials(name || user.name)}
              </span>

              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-center gap-2.5">
                  <h1 className="font-display text-[22px] font-semibold tracking-tight sm:text-[26px]">
                    {name || user.name}
                  </h1>
                  <Badge variant={isAdmin ? 'roleAdmin' : 'roleUser'}>
                    {isAdmin ? <ShieldCheck className="size-2.5" /> : <UserRound className="size-2.5" />}
                    {isAdmin ? 'Network admin' : 'Viewer'}
                  </Badge>
                </div>
                <p className="mt-1 text-[12.5px] text-muted-foreground">
                  {isAdmin
                    ? 'Full control over districts, areas, users and the national fibre network.'
                    : 'Read-only access to districts, areas, TJs and live fibre links.'}
                </p>
                <p className="mt-2 flex items-center gap-1.5 text-[10.5px] text-muted-foreground">
                  <CalendarDays className="size-3" />
                  Member since{' '}
                  {new Date(user.createdAt).toLocaleDateString(undefined, {
                    day: 'numeric',
                    month: 'long',
                    year: 'numeric',
                  })}
                </p>
              </div>
            </div>
          </section>

          <div className="grid gap-5 lg:grid-cols-2">
            <section className="anim-rise rounded-3xl border border-white/60 bg-white/45 p-5 backdrop-blur-xl dark:border-white/[0.07] dark:bg-white/[0.03]">
              <h2 className="font-display text-[14px] font-semibold">Profile details</h2>
              <p className="mt-1 text-[11.5px] text-muted-foreground">
                Your name, work email and mobile shown across the console.
              </p>

              <form onSubmit={saveProfile} className="mt-4 space-y-3.5">
                <div className="space-y-1.5">
                  <Label htmlFor="profile-name">Full name</Label>
                  <Input
                    id="profile-name"
                    required
                    minLength={2}
                    value={name}
                    onChange={(event) => setName(event.target.value)}
                  />
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="profile-email">Work email</Label>
                  <div className="relative">
                    <Mail className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground/70" />
                    <Input
                      id="profile-email"
                      type="email"
                      required
                      className="pl-9"
                      value={email}
                      onChange={(event) => setEmail(event.target.value)}
                    />
                  </div>
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="profile-mobile">Mobile</Label>
                  <div className="relative">
                    <Phone className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground/70" />
                    <Input
                      id="profile-mobile"
                      required
                      className="pl-9"
                      value={mobile}
                      onChange={(event) => setMobile(event.target.value)}
                    />
                  </div>
                </div>
                <div className="flex justify-end pt-1">
                  <Button type="submit" disabled={savingProfile}>
                    {savingProfile ? <Loader2 className="size-4 animate-spin" /> : null}
                    Save profile
                  </Button>
                </div>
              </form>
            </section>

            <section className="anim-rise rounded-3xl border border-white/60 bg-white/45 p-5 backdrop-blur-xl dark:border-white/[0.07] dark:bg-white/[0.03]">
              <h2 className="flex items-center gap-2 font-display text-[14px] font-semibold">
                <KeyRound className="size-4 text-primary" />
                Change password
              </h2>
              <p className="mt-1 text-[11.5px] text-muted-foreground">
                All existing sessions are signed out after the change.
              </p>

              <form onSubmit={savePassword} className="mt-4 space-y-3.5">
                <div className="space-y-1.5">
                  <Label htmlFor="current-password">Current password</Label>
                  <Input
                    id="current-password"
                    type="password"
                    autoComplete="current-password"
                    required
                    value={currentPassword}
                    onChange={(event) => setCurrentPassword(event.target.value)}
                  />
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="new-password">New password</Label>
                  <Input
                    id="new-password"
                    type="password"
                    autoComplete="new-password"
                    required
                    minLength={8}
                    value={newPassword}
                    onChange={(event) => setNewPassword(event.target.value)}
                  />
                </div>
                {newPassword ? <PasswordMeter password={newPassword} /> : null}
                <div className="space-y-1.5">
                  <Label htmlFor="confirm-password">Confirm new password</Label>
                  <Input
                    id="confirm-password"
                    type="password"
                    autoComplete="new-password"
                    required
                    minLength={8}
                    value={confirmPassword}
                    onChange={(event) => setConfirmPassword(event.target.value)}
                    aria-invalid={passwordMismatch}
                  />
                  <PasswordMatchHint
                    show={confirmPassword.length > 0}
                    matched={newPassword === confirmPassword}
                  />
                </div>
                <div className="flex justify-end pt-1">
                  <Button
                    type="submit"
                    disabled={savingPassword || passwordMismatch || newPassword.length < 8}
                  >
                    {savingPassword ? <Loader2 className="size-4 animate-spin" /> : null}
                    Update password
                  </Button>
                </div>
              </form>
            </section>
          </div>

        </main>
      </div>
    </div>
  );
}
