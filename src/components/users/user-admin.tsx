'use client';

import { useEffect, useState } from 'react';
import {
  Ban,
  Check,
  KeyRound,
  Loader2,
  MoreHorizontal,
  Pencil,
  Plus,
  ShieldCheck,
  ShieldOff,
  Trash2,
  UserPlus,
  X,
} from 'lucide-react';
import { toast } from 'sonner';
import { ConfirmDialog } from '@/components/map/confirm-dialog';
import { PasswordMeter } from '@/components/auth/password-meter';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { api, ApiError } from '@/lib/api';
import type { User } from '@/lib/types';

export type UserAdminAction =
  | { type: 'create' }
  | { type: 'edit'; user: User }
  | { type: 'reset'; user: User }
  | { type: 'delete'; user: User }
  | null;

export function PasswordMatchHint({ show, matched }: { show: boolean; matched: boolean }) {
  if (!show) return null;
  return matched ? (
    <p className="flex items-center gap-1.5 text-[11px] font-medium text-emerald-600 dark:text-emerald-400">
      <Check className="size-3.5" />
      Passwords match
    </p>
  ) : (
    <p className="flex items-center gap-1.5 text-[11px] font-medium text-destructive">
      <X className="size-3.5" />
      Passwords do not match
    </p>
  );
}

const EMPTY_NEW_USER = {
  name: '',
  email: '',
  mobile: '',
  password: '',
  confirm: '',
  role: 'user' as 'user' | 'admin',
};

/** The ⋯ menu on a user row: edit, reset password, role, block, delete. */
export function UserRowActions({
  member,
  isSelf,
  onAction,
  onChanged,
}: {
  member: User;
  isSelf: boolean;
  onAction: (action: UserAdminAction) => void;
  onChanged: () => unknown;
}) {
  if (isSelf) {
    return <span className="text-[10px] text-muted-foreground">—</span>;
  }

  async function update(patch: { role?: 'user' | 'admin'; blocked?: boolean }) {
    try {
      await api.updateUser(member.id, patch);
      toast.success(
        patch.blocked === true
          ? `${member.name} blocked`
          : patch.blocked === false
            ? `${member.name} unblocked`
            : `${member.name} is now ${patch.role === 'admin' ? 'an admin' : 'a viewer'}`,
      );
      await onChanged();
    } catch (err) {
      toast.error(err instanceof ApiError ? err.message : 'Could not update the account');
    }
  }

  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button variant="ghost" size="icon-sm" aria-label={`Manage ${member.name}`}>
          <MoreHorizontal className="size-4" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-52">
        <DropdownMenuItem onSelect={() => onAction({ type: 'edit', user: member })}>
          <Pencil className="size-3.5" />
          Edit details
        </DropdownMenuItem>
        <DropdownMenuItem onSelect={() => onAction({ type: 'reset', user: member })}>
          <KeyRound className="size-3.5" />
          Reset password
        </DropdownMenuItem>
        <DropdownMenuSeparator />
        <DropdownMenuItem
          onSelect={() =>
            update({ role: member.role === 'admin' ? 'user' : 'admin' })
          }
        >
          {member.role === 'admin' ? (
            <>
              <ShieldOff className="size-3.5" />
              Make viewer
            </>
          ) : (
            <>
              <ShieldCheck className="size-3.5" />
              Make admin
            </>
          )}
        </DropdownMenuItem>
        {member.blocked ? (
          <DropdownMenuItem onSelect={() => update({ blocked: false })}>
            <ShieldCheck className="size-3.5" />
            Unblock user
          </DropdownMenuItem>
        ) : (
          <DropdownMenuItem
            className="text-destructive focus:text-destructive"
            onSelect={() => update({ blocked: true })}
          >
            <Ban className="size-3.5" />
            Block user
          </DropdownMenuItem>
        )}
        <DropdownMenuSeparator />
        <DropdownMenuItem
          className="text-destructive focus:text-destructive"
          onSelect={() => onAction({ type: 'delete', user: member })}
        >
          <Trash2 className="size-3.5" />
          Delete user
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/** Create / edit-details / reset-password / delete-user dialogs, driven by `action`. */
export function UserAdminDialogs({
  action,
  onClose,
  onChanged,
}: {
  action: UserAdminAction;
  onClose: () => void;
  onChanged: () => unknown;
}) {
  const editing = action?.type === 'edit' ? action.user : null;
  const resetTarget = action?.type === 'reset' ? action.user : null;
  const deleting = action?.type === 'delete' ? action.user : null;

  const [newUser, setNewUser] = useState(EMPTY_NEW_USER);
  const [creating, setCreating] = useState(false);
  const [editForm, setEditForm] = useState({ name: '', email: '', mobile: '' });
  const [savingEdit, setSavingEdit] = useState(false);
  const [resetForm, setResetForm] = useState({ password: '', confirm: '' });
  const [resetting, setResetting] = useState(false);
  const [confirmingDelete, setConfirmingDelete] = useState(false);

  useEffect(() => {
    if (editing) {
      setEditForm({ name: editing.name, email: editing.email, mobile: editing.mobile });
    }
  }, [editing]);

  useEffect(() => {
    if (action?.type !== 'create') setNewUser(EMPTY_NEW_USER);
    if (action?.type !== 'reset') setResetForm({ password: '', confirm: '' });
  }, [action]);

  async function createAccount(event: React.FormEvent) {
    event.preventDefault();
    if (newUser.password !== newUser.confirm) {
      toast.error('Passwords do not match');
      return;
    }
    setCreating(true);
    try {
      await api.createUser({
        name: newUser.name.trim(),
        email: newUser.email.trim(),
        mobile: newUser.mobile.trim(),
        password: newUser.password,
        role: newUser.role,
      });
      toast.success(`Account created for ${newUser.name.trim()}`);
      onClose();
      await onChanged();
    } catch (err) {
      toast.error(err instanceof ApiError ? err.message : 'Could not create the account');
    } finally {
      setCreating(false);
    }
  }

  async function saveEdit(event: React.FormEvent) {
    event.preventDefault();
    if (!editing) return;
    setSavingEdit(true);
    try {
      await api.updateUser(editing.id, {
        name: editForm.name.trim(),
        email: editForm.email.trim(),
        mobile: editForm.mobile.trim(),
      });
      toast.success(`${editForm.name.trim()}'s profile updated`);
      onClose();
      await onChanged();
    } catch (err) {
      toast.error(err instanceof ApiError ? err.message : 'Could not update the profile');
    } finally {
      setSavingEdit(false);
    }
  }

  async function savePasswordReset(event: React.FormEvent) {
    event.preventDefault();
    if (!resetTarget) return;
    if (resetForm.password !== resetForm.confirm) {
      toast.error('Passwords do not match');
      return;
    }
    setResetting(true);
    try {
      await api.resetUserPassword(resetTarget.id, resetForm.password);
      toast.success(`Password reset for ${resetTarget.name} — their sessions were signed out`);
      onClose();
    } catch (err) {
      toast.error(err instanceof ApiError ? err.message : 'Could not reset the password');
    } finally {
      setResetting(false);
    }
  }

  async function confirmDelete() {
    if (!deleting) return;
    setConfirmingDelete(true);
    try {
      await api.deleteUser(deleting.id);
      toast.success(`${deleting.name}'s account deleted`);
      onClose();
      await onChanged();
    } catch (err) {
      toast.error(err instanceof ApiError ? err.message : 'Could not delete the account');
    } finally {
      setConfirmingDelete(false);
    }
  }

  return (
    <>
      <Dialog open={action?.type === 'create'} onOpenChange={(open) => !open && onClose()}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <UserPlus className="size-4 text-primary" />
              Create user account
            </DialogTitle>
            <DialogDescription>
              The new operator signs in with this email and password. Share the credentials securely.
            </DialogDescription>
          </DialogHeader>

          <form onSubmit={createAccount} className="space-y-3.5">
            <DialogBody className="space-y-3.5">
              <div className="grid gap-3.5 sm:grid-cols-2">
                <div className="space-y-1.5">
                  <Label htmlFor="new-user-name">Full name</Label>
                  <Input
                    id="new-user-name"
                    required
                    minLength={2}
                    value={newUser.name}
                    onChange={(event) => setNewUser({ ...newUser, name: event.target.value })}
                  />
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="new-user-role">Role</Label>
                  <Select
                    value={newUser.role}
                    onValueChange={(value) =>
                      setNewUser({ ...newUser, role: value as 'user' | 'admin' })
                    }
                  >
                    <SelectTrigger id="new-user-role">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="user">Viewer · read-only</SelectItem>
                      <SelectItem value="admin">Admin · full control</SelectItem>
                    </SelectContent>
                  </Select>
                </div>
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="new-user-email">Work email</Label>
                <Input
                  id="new-user-email"
                  type="email"
                  required
                  value={newUser.email}
                  onChange={(event) => setNewUser({ ...newUser, email: event.target.value })}
                />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="new-user-mobile">Mobile</Label>
                <Input
                  id="new-user-mobile"
                  required
                  value={newUser.mobile}
                  onChange={(event) => setNewUser({ ...newUser, mobile: event.target.value })}
                />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="new-user-password">Temporary password</Label>
                <Input
                  id="new-user-password"
                  type="password"
                  autoComplete="new-password"
                  required
                  minLength={8}
                  value={newUser.password}
                  onChange={(event) => setNewUser({ ...newUser, password: event.target.value })}
                />
                {newUser.password ? <PasswordMeter password={newUser.password} /> : null}
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="new-user-confirm">Confirm password</Label>
                <Input
                  id="new-user-confirm"
                  type="password"
                  autoComplete="new-password"
                  required
                  minLength={8}
                  value={newUser.confirm}
                  onChange={(event) => setNewUser({ ...newUser, confirm: event.target.value })}
                  aria-invalid={
                    newUser.confirm.length > 0 && newUser.password !== newUser.confirm
                  }
                />
                <PasswordMatchHint
                  show={newUser.confirm.length > 0}
                  matched={newUser.password === newUser.confirm}
                />
              </div>
            </DialogBody>

            <DialogFooter>
              <Button type="button" variant="ghost" onClick={onClose}>
                Cancel
              </Button>
              <Button
                type="submit"
                disabled={
                  creating ||
                  newUser.password.length < 8 ||
                  newUser.password !== newUser.confirm
                }
              >
                {creating ? <Loader2 className="size-4 animate-spin" /> : <Plus className="size-4" />}
                Create account
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      <Dialog open={Boolean(editing)} onOpenChange={(open) => !open && onClose()}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <Pencil className="size-4 text-primary" />
              Edit {editing?.name}
            </DialogTitle>
            <DialogDescription>
              Update this operator's name, email and mobile. Their sessions are signed out.
            </DialogDescription>
          </DialogHeader>

          <form onSubmit={saveEdit} className="space-y-3.5">
            <DialogBody className="space-y-3.5">
              <div className="space-y-1.5">
                <Label htmlFor="edit-user-name">Full name</Label>
                <Input
                  id="edit-user-name"
                  required
                  minLength={2}
                  value={editForm.name}
                  onChange={(event) => setEditForm({ ...editForm, name: event.target.value })}
                />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="edit-user-email">Work email</Label>
                <Input
                  id="edit-user-email"
                  type="email"
                  required
                  value={editForm.email}
                  onChange={(event) => setEditForm({ ...editForm, email: event.target.value })}
                />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="edit-user-mobile">Mobile</Label>
                <Input
                  id="edit-user-mobile"
                  required
                  value={editForm.mobile}
                  onChange={(event) => setEditForm({ ...editForm, mobile: event.target.value })}
                />
              </div>
            </DialogBody>

            <DialogFooter>
              <Button type="button" variant="ghost" onClick={onClose}>
                Cancel
              </Button>
              <Button type="submit" disabled={savingEdit}>
                {savingEdit ? <Loader2 className="size-4 animate-spin" /> : null}
                Save changes
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      <Dialog open={Boolean(resetTarget)} onOpenChange={(open) => !open && onClose()}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <KeyRound className="size-4 text-primary" />
              Reset password — {resetTarget?.name}
            </DialogTitle>
            <DialogDescription>
              Set a new password for this operator. All of their sessions are signed out
              immediately.
            </DialogDescription>
          </DialogHeader>

          <form onSubmit={savePasswordReset} className="space-y-3.5">
            <DialogBody className="space-y-3.5">
              <div className="space-y-1.5">
                <Label htmlFor="reset-user-password">New password</Label>
                <Input
                  id="reset-user-password"
                  type="password"
                  autoComplete="new-password"
                  required
                  minLength={8}
                  value={resetForm.password}
                  onChange={(event) =>
                    setResetForm({ ...resetForm, password: event.target.value })
                  }
                />
                {resetForm.password ? <PasswordMeter password={resetForm.password} /> : null}
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="reset-user-confirm">Confirm password</Label>
                <Input
                  id="reset-user-confirm"
                  type="password"
                  autoComplete="new-password"
                  required
                  minLength={8}
                  value={resetForm.confirm}
                  onChange={(event) =>
                    setResetForm({ ...resetForm, confirm: event.target.value })
                  }
                  aria-invalid={
                    resetForm.confirm.length > 0 && resetForm.password !== resetForm.confirm
                  }
                />
                <PasswordMatchHint
                  show={resetForm.confirm.length > 0}
                  matched={resetForm.password === resetForm.confirm}
                />
              </div>
            </DialogBody>

            <DialogFooter>
              <Button type="button" variant="ghost" onClick={onClose}>
                Cancel
              </Button>
              <Button
                type="submit"
                disabled={
                  resetting ||
                  resetForm.password.length < 8 ||
                  resetForm.password !== resetForm.confirm
                }
              >
                {resetting ? <Loader2 className="size-4 animate-spin" /> : null}
                Reset password
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      <ConfirmDialog
        open={Boolean(deleting)}
        onOpenChange={(open) => !open && onClose()}
        title={`Delete ${deleting?.name ?? 'user'}?`}
        description="Their account, sessions and sign-in access are removed permanently. Devices and network records they created are kept."
        confirmLabel="Delete user"
        loading={confirmingDelete}
        onConfirm={confirmDelete}
      />
    </>
  );
}
