'use client';

import { useEffect, useMemo, useState } from 'react';
import { useRouter } from 'next/navigation';
import useSWR from 'swr';
import {
  ArrowDown,
  ArrowUp,
  ArrowUpDown,
  ChevronLeft,
  ChevronRight,
  Loader2,
  Search,
  ShieldCheck,
  UserPlus,
  UserRound,
  Users,
  X,
} from 'lucide-react';
import {
  flexRender,
  getCoreRowModel,
  getFilteredRowModel,
  getPaginationRowModel,
  getSortedRowModel,
  useReactTable,
  type ColumnDef,
  type SortingState,
} from '@tanstack/react-table';
import { DirectoryHeader } from '@/components/directory/directory-header';
import { BrandMark } from '@/components/brand';
import {
  UserAdminDialogs,
  UserRowActions,
  type UserAdminAction,
} from '@/components/users/user-admin';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { fetcher } from '@/lib/api';
import { useAuth } from '@/lib/auth-context';
import type { User } from '@/lib/types';
import { cn, initials } from '@/lib/utils';

const PAGE_SIZE_OPTIONS = [10, 25, 50];

export default function UsersPage() {
  const router = useRouter();
  const { user, status, isAdmin } = useAuth();

  const [search, setSearch] = useState('');
  const [sorting, setSorting] = useState<SortingState>([{ id: 'name', desc: false }]);
  const [adminAction, setAdminAction] = useState<UserAdminAction>(null);

  const { data: users, isLoading, mutate } = useSWR<User[]>(
    status === 'authenticated' && isAdmin ? '/auth/users' : null,
    fetcher,
    { revalidateOnFocus: false },
  );

  useEffect(() => {
    if (status === 'anonymous') router.replace('/login');
    if (status === 'authenticated' && !isAdmin) router.replace('/');
  }, [status, isAdmin, router]);

  const columns = useMemo<ColumnDef<User>[]>(
    () => [
      {
        id: 'name',
        accessorFn: (member) => member.name,
        header: 'User',
        cell: ({ row }) => {
          const member = row.original;
          return (
            <div className="flex items-center gap-2.5">
              <span
                className={cn(
                  'grid size-8 shrink-0 place-items-center rounded-lg text-[10px] font-bold',
                  member.role === 'admin'
                    ? 'bg-amber-400/15 text-amber-600 dark:text-amber-300'
                    : 'bg-sky-400/15 text-sky-600 dark:text-sky-300',
                )}
              >
                {initials(member.name)}
              </span>
              <div className="min-w-0">
                <p className="truncate font-semibold">
                  {member.name}
                  {member.id === user?.id ? (
                    <span className="ml-1.5 text-[9px] font-semibold uppercase tracking-[0.12em] text-muted-foreground">
                      you
                    </span>
                  ) : null}
                </p>
                <p className="truncate text-[10.5px] text-muted-foreground">{member.email}</p>
              </div>
            </div>
          );
        },
      },
      {
        id: 'mobile',
        accessorFn: (member) => member.mobile,
        header: 'Mobile',
        cell: ({ getValue }) => (
          <span className="text-muted-foreground">{getValue<string>()}</span>
        ),
      },
      {
        id: 'role',
        accessorFn: (member) => member.role,
        header: 'Role',
        cell: ({ row }) => {
          const member = row.original;
          return (
            <div className="flex items-center gap-1.5">
              <Badge variant={member.role === 'admin' ? 'roleAdmin' : 'roleUser'}>
                {member.role === 'admin' ? (
                  <ShieldCheck className="size-2.5" />
                ) : (
                  <UserRound className="size-2.5" />
                )}
                {member.role}
              </Badge>
              {member.blocked ? <Badge variant="cut">blocked</Badge> : null}
            </div>
          );
        },
      },
      {
        id: 'status',
        accessorFn: (member) => (member.blocked ? 'blocked' : 'active'),
        header: 'Status',
        cell: ({ getValue }) => (
          <Badge variant={getValue<string>() === 'blocked' ? 'cut' : 'active'}>
            {getValue<string>()}
          </Badge>
        ),
      },
      {
        id: 'joined',
        accessorFn: (member) => new Date(member.createdAt).getTime(),
        header: 'Joined',
        cell: ({ row }) => (
          <span className="text-muted-foreground">
            {new Date(row.original.createdAt).toLocaleDateString(undefined, {
              day: 'numeric',
              month: 'short',
              year: 'numeric',
            })}
          </span>
        ),
      },
      {
        id: 'actions',
        enableSorting: false,
        header: () => <span className="block text-right">Actions</span>,
        cell: ({ row }) => (
          <div className="text-right">
            <UserRowActions
              member={row.original}
              isSelf={row.original.id === user?.id}
              onAction={setAdminAction}
              onChanged={mutate}
            />
          </div>
        ),
      },
    ],
    [user?.id, mutate],
  );

  const table = useReactTable({
    data: users ?? [],
    columns,
    state: { sorting, globalFilter: search },
    onSortingChange: setSorting,
    onGlobalFilterChange: setSearch,
    getCoreRowModel: getCoreRowModel(),
    getSortedRowModel: getSortedRowModel(),
    getFilteredRowModel: getFilteredRowModel(),
    getPaginationRowModel: getPaginationRowModel(),
    initialState: { pagination: { pageSize: 10 } },
    globalFilterFn: (row, _columnId, filterValue) => {
      const query = String(filterValue).trim().toLowerCase();
      if (!query) return true;
      const member = row.original;
      return [member.name, member.email, member.mobile].some((field) =>
        field.toLowerCase().includes(query),
      );
    },
  });

  if (status === 'loading' || (status === 'authenticated' && !isAdmin)) {
    return (
      <div className="app-canvas grain grid h-[100dvh] place-items-center">
        <div className="flex flex-col items-center gap-4">
          <BrandMark className="size-12" />
          <p className="flex items-center gap-2 text-[11px] font-semibold uppercase tracking-[0.18em] text-muted-foreground">
            <Loader2 className="size-3.5 animate-spin" />
            Checking access
          </p>
        </div>
      </div>
    );
  }

  const { pageIndex } = table.getState().pagination;
  const pageCount = table.getPageCount();
  const totalRows = table.getFilteredRowModel().rows.length;

  return (
    <div className="app-canvas grain min-h-[100dvh] w-full p-2 sm:p-4">
      <div className="flex min-h-[calc(100dvh-1rem)] w-full flex-col gap-5 rounded-[22px] app-shell p-4 sm:rounded-[30px] sm:p-6 lg:p-8">
        <DirectoryHeader />

        <main className="flex-1 space-y-5">
          <section className="anim-rise rounded-3xl border border-white/60 bg-white/45 p-5 backdrop-blur-xl dark:border-white/[0.07] dark:bg-white/[0.03]">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <h1 className="flex items-center gap-2 font-display text-[18px] font-semibold tracking-tight">
                  <Users className="size-5 text-primary" />
                  Users
                </h1>
                <p className="mt-1 text-[11.5px] text-muted-foreground">
                  {users?.length ?? 0} accounts · admins manage the network, viewers are read-only
                </p>
              </div>
              <Button size="sm" onClick={() => setAdminAction({ type: 'create' })}>
                <UserPlus className="size-4" />
                New user
              </Button>
            </div>

            <div className="relative mt-4 max-w-sm">
              <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground/70" />
              <Input
                value={search}
                onChange={(event) => {
                  setSearch(event.target.value);
                  table.setPageIndex(0);
                }}
                placeholder="Search name, email or mobile…"
                className="h-10 rounded-xl pl-9 pr-9 text-[12.5px]"
                aria-label="Search users"
              />
              {search ? (
                <button
                  type="button"
                  onClick={() => setSearch('')}
                  className="absolute right-1.5 top-1/2 grid size-6 -translate-y-1/2 place-items-center rounded-md text-muted-foreground transition hover:bg-accent hover:text-foreground"
                  aria-label="Clear search"
                >
                  <X className="size-3" />
                </button>
              ) : null}
            </div>
          </section>

          <section className="anim-rise overflow-hidden rounded-3xl border border-white/60 bg-white/45 backdrop-blur-xl dark:border-white/[0.07] dark:bg-white/[0.03]">
            <div className="overflow-x-auto">
              <table className="w-full min-w-[720px] text-left text-[12px]">
                <thead>
                  {table.getHeaderGroups().map((headerGroup) => (
                    <tr
                      key={headerGroup.id}
                      className="border-b border-white/60 bg-white/40 text-[9px] font-semibold uppercase tracking-[0.14em] text-muted-foreground dark:border-white/[0.06] dark:bg-white/[0.03]"
                    >
                      {headerGroup.headers.map((header) => {
                        const canSort = header.column.getCanSort();
                        const sorted = header.column.getIsSorted();
                        return (
                          <th key={header.id} className="px-4 py-2.5 font-semibold">
                            {header.isPlaceholder ? null : canSort ? (
                              <button
                                type="button"
                                onClick={header.column.getToggleSortingHandler()}
                                className={cn(
                                  'inline-flex items-center gap-1 transition hover:text-foreground',
                                  header.column.id === 'actions' && 'justify-end w-full',
                                )}
                              >
                                {flexRender(header.column.columnDef.header, header.getContext())}
                                {sorted === 'asc' ? (
                                  <ArrowUp className="size-3" />
                                ) : sorted === 'desc' ? (
                                  <ArrowDown className="size-3" />
                                ) : (
                                  <ArrowUpDown className="size-3 opacity-40" />
                                )}
                              </button>
                            ) : (
                              flexRender(header.column.columnDef.header, header.getContext())
                            )}
                          </th>
                        );
                      })}
                    </tr>
                  ))}
                </thead>
                <tbody>
                  {isLoading ? (
                    <tr>
                      <td colSpan={columns.length} className="px-4 py-10 text-center">
                        <Loader2 className="mx-auto size-4 animate-spin text-muted-foreground" />
                      </td>
                    </tr>
                  ) : table.getRowModel().rows.length === 0 ? (
                    <tr>
                      <td colSpan={columns.length} className="px-4 py-10 text-center">
                        <p className="font-display text-[13px] font-semibold">No users found</p>
                        <p className="mt-1 text-[11px] text-muted-foreground">
                          {search ? 'Try a different search.' : 'Create the first account.'}
                        </p>
                      </td>
                    </tr>
                  ) : (
                    table.getRowModel().rows.map((row) => (
                      <tr
                        key={row.id}
                        className="border-b border-white/40 last:border-0 transition-colors hover:bg-white/40 dark:border-white/[0.04] dark:hover:bg-white/[0.03]"
                      >
                        {row.getVisibleCells().map((cell) => (
                          <td key={cell.id} className="px-4 py-2.5">
                            {flexRender(cell.column.columnDef.cell, cell.getContext())}
                          </td>
                        ))}
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-3 border-t border-white/60 px-4 py-3 dark:border-white/[0.06]">
              <div className="flex items-center gap-2 text-[11px] text-muted-foreground">
                <span>
                  {totalRows} {totalRows === 1 ? 'user' : 'users'}
                  {search ? ' matching' : ''}
                </span>
                <span className="text-white/30 dark:text-white/10">·</span>
                <span>
                  Page {pageIndex + 1} of {Math.max(pageCount, 1)}
                </span>
              </div>

              <div className="flex items-center gap-2">
                <span className="text-[10px] font-semibold uppercase tracking-[0.12em] text-muted-foreground">
                  Rows
                </span>
                <select
                  value={table.getState().pagination.pageSize}
                  onChange={(event) => table.setPageSize(Number(event.target.value))}
                  className="h-8 rounded-lg border border-white/60 bg-white/60 px-2 text-[11px] outline-none dark:border-white/10 dark:bg-white/[0.05]"
                  aria-label="Rows per page"
                >
                  {PAGE_SIZE_OPTIONS.map((size) => (
                    <option key={size} value={size}>
                      {size}
                    </option>
                  ))}
                </select>

                <div className="flex items-center gap-1">
                  <Button
                    variant="ghost"
                    size="icon-sm"
                    onClick={() => table.previousPage()}
                    disabled={!table.getCanPreviousPage()}
                    aria-label="Previous page"
                  >
                    <ChevronLeft className="size-4" />
                  </Button>
                  <Button
                    variant="ghost"
                    size="icon-sm"
                    onClick={() => table.nextPage()}
                    disabled={!table.getCanNextPage()}
                    aria-label="Next page"
                  >
                    <ChevronRight className="size-4" />
                  </Button>
                </div>
              </div>
            </div>
          </section>
        </main>
      </div>

      <UserAdminDialogs
        action={adminAction}
        onClose={() => setAdminAction(null)}
        onChanged={mutate}
      />
    </div>
  );
}
