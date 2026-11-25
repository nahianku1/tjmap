'use client';

import Link from 'next/link';
import { useParams, useRouter } from 'next/navigation';
import { useEffect, useMemo, useState } from 'react';
import useSWR from 'swr';
import {
  ArrowLeft,
  ArrowUpRight,
  Cable,
  ChevronRight,
  Layers,
  Loader2,
  MapPin,
  MoreHorizontal,
  Pencil,
  Plus,
  RefreshCw,
  Scissors,
  Search,
  Server,
  Trash2,
  User,
  Waypoints,
  X,
} from 'lucide-react';
import { toast } from 'sonner';
import { DirectoryHeader } from '@/components/directory/directory-header';
import { AreaDialog } from '@/components/directory/area-dialog';
import { DistrictDialog } from '@/components/directory/district-dialog';
import { ConfirmDialog } from '@/components/map/confirm-dialog';
import { BrandMark } from '@/components/brand';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Skeleton } from '@/components/ui/skeleton';
import { MetricCard } from '@/components/ui/card';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { api, ApiError, fetcher } from '@/lib/api';
import { useAuth } from '@/lib/auth-context';
import type { Area, District } from '@/lib/types';
import { cn, pluralise } from '@/lib/utils';

export default function DistrictPage() {
  const params = useParams<{ id: string }>();
  const districtId = params?.id;
  const router = useRouter();
  const { status, isAdmin } = useAuth();

  const { data, error, isLoading, mutate } = useSWR<District>(
    status === 'authenticated' && districtId ? `/districts/${districtId}` : null,
    fetcher,
    { revalidateOnFocus: false, shouldRetryOnError: false },
  );

  const [search, setSearch] = useState('');
  const [areaDialog, setAreaDialog] = useState<{ area: Area | null } | null>(null);
  const [districtDialogOpen, setDistrictDialogOpen] = useState(false);
  const [areaToDelete, setAreaToDelete] = useState<Area | null>(null);
  const [deleteDistrict, setDeleteDistrict] = useState(false);
  const [deleting, setDeleting] = useState(false);

  useEffect(() => {
    if (status === 'anonymous') router.replace('/login');
  }, [status, router]);

  const areas = useMemo(() => data?.areas ?? [], [data]);
  const filtered = useMemo(() => {
    const query = search.trim().toLowerCase();
    if (!query) return areas;
    return areas.filter(
      (area) =>
        area.name.toLowerCase().includes(query) ||
        (area.code ?? '').toLowerCase().includes(query) ||
        (area.description ?? '').toLowerCase().includes(query),
    );
  }, [areas, search]);

  async function confirmDeleteArea() {
    if (!areaToDelete) return;
    setDeleting(true);
    try {
      await api.deleteArea(areaToDelete.id);
      toast.success(`${areaToDelete.name} deleted`, {
        description: 'TJs in this area stay on the network but become unassigned.',
      });
      setAreaToDelete(null);
      await mutate();
    } catch (err) {
      toast.error(err instanceof ApiError ? err.message : 'Could not delete this area');
    } finally {
      setDeleting(false);
    }
  }

  async function confirmDeleteDistrict() {
    if (!data) return;
    setDeleting(true);
    try {
      await api.deleteDistrict(data.id);
      toast.success(`${data.name} deleted`);
      router.replace('/');
    } catch (err) {
      toast.error(err instanceof ApiError ? err.message : 'Could not delete this district');
      setDeleting(false);
    }
  }

  if (status === 'loading') {
    return (
      <div className="app-canvas grain grid h-[100dvh] place-items-center">
        <div className="flex flex-col items-center gap-4">
          <BrandMark className="size-12" />
          <p className="flex items-center gap-2 text-[11px] font-semibold uppercase tracking-[0.18em] text-muted-foreground">
            <Loader2 className="size-3.5 animate-spin" />
            Loading district
          </p>
        </div>
      </div>
    );
  }

  if (status === 'anonymous') {
    return <div className="app-canvas h-[100dvh]" />;
  }

  return (
    <div className="app-canvas grain min-h-[100dvh] w-full p-2 sm:p-4">
      <div className="flex min-h-[calc(100dvh-1rem)] w-full flex-col gap-5 rounded-[22px] app-shell p-4 sm:rounded-[30px] sm:p-6 lg:p-8">
        <DirectoryHeader mapHref="/map" />

        <nav className="flex items-center gap-1.5 text-[11px] text-muted-foreground">
          <Link href="/" className="inline-flex items-center gap-1 transition hover:text-foreground">
            <ArrowLeft className="size-3.5" />
            Districts
          </Link>
          <ChevronRight className="size-3 opacity-50" />
          <span className="truncate font-medium text-foreground">{data?.name ?? 'District'}</span>
        </nav>

        {error ? (
          <div className="flex items-center gap-3 rounded-2xl border border-destructive/25 bg-destructive/10 px-4 py-3">
            <p className="min-w-0 flex-1 text-[12px] text-destructive">
              {error instanceof Error ? error.message : 'Could not load this district.'}
            </p>
            <Button size="sm" variant="ghost" onClick={() => mutate()} className="text-destructive">
              <RefreshCw className="size-3.5" />
              Retry
            </Button>
          </div>
        ) : null}

        <main className="flex-1 space-y-6">
          {isLoading && !data ? (
            <Skeleton className="h-[176px] w-full rounded-3xl" />
          ) : data ? (
            <section className="anim-rise relative overflow-hidden rounded-3xl border border-white/60 bg-gradient-to-br from-white/65 via-white/35 to-transparent p-5 sm:p-6 dark:border-white/[0.07] dark:from-white/[0.07] dark:via-white/[0.025]">
              <div className="pointer-events-none absolute -right-20 -top-24 size-64 rounded-full bg-teal-400/15 blur-3xl" />
              <div className="pointer-events-none absolute -bottom-28 left-1/3 size-56 rounded-full bg-violet-500/12 blur-3xl" />

              <div className="relative flex flex-col gap-5 lg:flex-row lg:items-start lg:justify-between">
                <div className="flex min-w-0 items-start gap-3.5">
                  <span className="grid size-12 shrink-0 place-items-center rounded-2xl border border-white/70 bg-gradient-to-br from-teal-400/25 to-cyan-500/10 text-primary shadow-[0_16px_35px_-22px_rgba(20,184,166,0.8)] dark:border-white/10 dark:from-teal-400/20">
                    <Layers className="size-5" />
                  </span>
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="rounded-lg border border-white/60 bg-white/70 px-2 py-0.5 font-mono text-[10px] font-bold tracking-wider text-primary dark:border-white/10 dark:bg-white/[0.06]">
                        {data.code}
                      </span>
                      <span className="inline-flex items-center gap-1.5 text-[9.5px] font-semibold uppercase tracking-[0.14em] text-muted-foreground">
                        <span className="size-1.5 rounded-full bg-emerald-500" />
                        Network directory
                      </span>
                    </div>
                    <h1 className="text-gradient mt-2 font-display text-[28px] font-semibold leading-tight tracking-tight sm:text-[34px]">
                      {data.name}
                    </h1>
                    <p className="mt-2 max-w-2xl text-[12.5px] leading-relaxed text-muted-foreground">
                      {data.description ??
                        `${data.areaCount} ${pluralise(data.areaCount, 'service area')} with ${data.oltCount} ${pluralise(data.oltCount, 'OLT')}, ${data.tjCount} ${pluralise(data.tjCount, 'TJ', 'TJs')} and ${data.onuCount} ${pluralise(data.onuCount, 'ONU')}.`}
                    </p>
                  </div>
                </div>

                <div className="flex shrink-0 flex-wrap items-center gap-2">
                  <span className="mr-1 hidden items-center gap-1.5 rounded-full border border-emerald-400/25 bg-emerald-400/10 px-2.5 py-1 text-[9.5px] font-semibold uppercase tracking-[0.12em] text-emerald-600 sm:inline-flex dark:text-emerald-300">
                    <span className="size-1.5 rounded-full bg-emerald-500" />
                    {data.oltCount + data.tjCount + data.onuCount} devices
                  </span>
                  {isAdmin ? (
                    <>
                      <Button onClick={() => setAreaDialog({ area: null })} className="h-9">
                        <Plus className="size-4" />
                        New area
                      </Button>
                      <Button
                        variant="subtle"
                        size="icon"
                        onClick={() => setDistrictDialogOpen(true)}
                        aria-label="Edit district"
                      >
                        <Pencil className="size-3.5" />
                      </Button>
                      <Button
                        variant="ghost"
                        size="icon"
                        onClick={() => setDeleteDistrict(true)}
                        aria-label="Delete district"
                        className="text-muted-foreground hover:bg-destructive/10 hover:text-destructive"
                      >
                        <Trash2 className="size-4" />
                      </Button>
                    </>
                  ) : (
                    <Button asChild variant="subtle" size="sm" className="h-9">
                      <Link href="/map">
                        Open national map
                        <ArrowUpRight className="size-3.5" />
                      </Link>
                    </Button>
                  )}
                </div>
              </div>

              <div className="relative mt-5">
                <div className="mb-2.5 flex items-end justify-between gap-3">
                  <div>
                    <p className="font-display text-[12px] font-semibold">District overview</p>
                    <p className="mt-0.5 text-[10.5px] text-muted-foreground">
                      Complete inventory across every service area and sub-area
                    </p>
                  </div>
                  <span className="hidden font-mono text-[9.5px] text-muted-foreground sm:inline">
                    {data.subAreaCount} sub-areas mapped
                  </span>
                </div>
                <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 xl:grid-cols-6">
                  <MetricCard
                    label="Service areas"
                    value={data.areaCount}
                    icon={MapPin}
                    tone="primary"
                    detail={`${data.subAreaCount} sub-areas`}
                  />
                  <MetricCard label="OLTs" value={data.oltCount} icon={Server} tone="sky" />
                  <MetricCard label="TJs" value={data.tjCount} icon={Waypoints} tone="violet" />
                  <MetricCard label="ONUs" value={data.onuCount} icon={User} tone="amber" />
                  <MetricCard
                    label="Fibre links"
                    value={data.linkCount}
                    icon={Cable}
                    tone="emerald"
                    detail="All endpoint types"
                  />
                  <MetricCard
                    label="Cuts"
                    value={data.cutCount + data.cutLinkCount}
                    icon={Scissors}
                    tone={data.cutCount + data.cutLinkCount > 0 ? 'rose' : 'emerald'}
                    detail={`${data.cutCount} ${pluralise(data.cutCount, 'TJ')} · ${data.cutLinkCount} ${pluralise(data.cutLinkCount, 'link')}`}
                  />
                </div>
              </div>
            </section>
          ) : null}

          <section className="space-y-3">
            <div className="flex flex-wrap items-end justify-between gap-3">
              <div>
                <h2 className="font-display text-[13px] font-semibold uppercase tracking-[0.14em] text-muted-foreground">
                  Service areas
                </h2>
                <p className="mt-1 text-[11.5px] text-muted-foreground">
                  {filtered.length} of {areas.length} areas · open an area for its live map
                </p>
              </div>
              <div className="relative w-full sm:w-64">
                <Search className="pointer-events-none absolute left-3 top-1/2 size-3.5 -translate-y-1/2 text-muted-foreground/70" />
                <Input
                  value={search}
                  onChange={(event) => setSearch(event.target.value)}
                  placeholder="Search areas…"
                  className="h-9 rounded-xl pl-9 pr-9 text-[12px]"
                  aria-label="Search areas"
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
            </div>

            {isLoading && areas.length === 0 ? (
              <div className="grid gap-3.5 sm:grid-cols-2 lg:grid-cols-3 2xl:grid-cols-4">
                {[0, 1, 2, 3].map((index) => (
                  <Skeleton key={index} className="h-[228px] w-full rounded-3xl" />
                ))}
              </div>
            ) : filtered.length === 0 ? (
              <div className="rounded-3xl border border-dashed border-border px-6 py-14 text-center">
                <Layers className="mx-auto size-6 text-muted-foreground/60" />
                <p className="mt-2 font-display text-[14px] font-semibold">
                  {areas.length === 0 ? 'No areas in this district yet' : 'No areas match that search'}
                </p>
                <p className="mt-1 text-[11.5px] text-muted-foreground">
                  {areas.length === 0
                    ? isAdmin
                      ? 'Add the first area, then assign TJs to it from the map.'
                      : 'Ask an admin to add service areas here.'
                    : 'Try a different area name or code.'}
                </p>
                {areas.length === 0 && isAdmin ? (
                  <Button onClick={() => setAreaDialog({ area: null })} className="mt-4">
                    <Plus className="size-4" />
                    New area
                  </Button>
                ) : null}
              </div>
            ) : (
              <div className="grid gap-3.5 sm:grid-cols-2 lg:grid-cols-3 2xl:grid-cols-4">
                {filtered.map((area, index) => {
                  const cutTotal = area.cutCount + area.cutLinkCount;
                  return (
                  <article
                    key={area.id}
                    className="group anim-rise relative overflow-hidden rounded-3xl border border-white/60 bg-white/55 p-4 shadow-[0_18px_50px_-38px_rgba(15,23,42,0.6)] backdrop-blur-xl transition-all duration-300 hover:-translate-y-0.5 hover:border-primary/30 hover:shadow-[0_28px_60px_-34px_rgba(20,184,166,0.5)] dark:border-white/[0.08] dark:bg-white/[0.035]"
                    style={{ animationDelay: `${Math.min(index, 8) * 40}ms` }}
                  >
                    <div className="pointer-events-none absolute inset-x-0 -top-20 h-32 bg-gradient-to-br from-teal-400/15 via-cyan-400/10 to-transparent opacity-70 blur-2xl transition-opacity duration-500 group-hover:opacity-100" />
                    <Link href={`/areas/${area.id}`} className="relative block">
                      <div className="flex items-start gap-3 pr-8">
                        <span className="grid size-10 shrink-0 place-items-center rounded-2xl border border-white/60 bg-white/70 text-primary shadow-[0_12px_30px_-22px_rgba(20,184,166,0.9)] dark:border-white/10 dark:bg-white/[0.06]">
                          <MapPin className="size-4" />
                        </span>
                        <div className="min-w-0">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <h3 className="truncate font-display text-[15px] font-semibold leading-tight">
                              {area.name}
                            </h3>
                            {area.code ? (
                              <span className="rounded-md bg-white/60 px-1.5 py-0.5 font-mono text-[8.5px] font-semibold tracking-wide text-primary dark:bg-white/[0.06]">
                                {area.code}
                              </span>
                            ) : null}
                          </div>
                          <p className="mt-1 line-clamp-2 min-h-7 text-[10.5px] leading-relaxed text-muted-foreground">
                            {area.description ??
                              `${area.oltCount + area.tjCount + area.onuCount} devices mapped in this service area.`}
                          </p>
                        </div>
                      </div>

                      <div className="mt-3.5 grid grid-cols-4 gap-1.5">
                        <AreaMetric label="OLT" value={area.oltCount} tone="text-sky-500" />
                        <AreaMetric label="TJ" value={area.tjCount} tone="text-violet-500" />
                        <AreaMetric label="ONU" value={area.onuCount} tone="text-amber-500" />
                        <AreaMetric label="Links" value={area.linkCount} tone="text-teal-500" />
                      </div>

                      <div className="mt-3 flex items-center justify-between gap-2 border-t border-white/50 pt-3 dark:border-white/[0.06]">
                        <div className="flex min-w-0 items-center gap-2">
                          <span className="inline-flex shrink-0 items-center gap-1 rounded-full bg-white/55 px-2 py-0.5 text-[9px] font-medium text-muted-foreground dark:bg-white/[0.04]">
                            <Layers className="size-2.5" />
                            {area.subAreaCount} zones
                          </span>
                          <span
                            className={cn(
                              'inline-flex shrink-0 items-center gap-1 text-[9px] font-semibold',
                              cutTotal > 0 ? 'text-rose-500' : 'text-emerald-600 dark:text-emerald-400',
                            )}
                          >
                            {cutTotal > 0 ? <Scissors className="size-2.5" /> : <span className="size-1.5 rounded-full bg-current" />}
                            {cutTotal > 0 ? `${cutTotal} ${pluralise(cutTotal, 'cut')}` : 'Healthy'}
                          </span>
                        </div>
                        <span className="inline-flex shrink-0 items-center gap-1 text-[10.5px] font-semibold text-primary transition-all duration-300 group-hover:gap-1.5">
                          Open map
                          <ArrowUpRight className="size-3.5" />
                        </span>
                      </div>
                    </Link>

                    {isAdmin ? (
                      <div className="absolute right-2 top-2 z-10 opacity-100 transition-opacity lg:opacity-0 lg:group-hover:opacity-100 lg:focus-within:opacity-100">
                        <DropdownMenu>
                          <DropdownMenuTrigger asChild>
                            <Button
                              variant="ghost"
                              size="icon-sm"
                              aria-label={`Manage ${area.name}`}
                              className="bg-white/50 dark:bg-white/[0.06]"
                            >
                              <MoreHorizontal className="size-4" />
                            </Button>
                          </DropdownMenuTrigger>
                          <DropdownMenuContent align="end" className="w-40">
                            <DropdownMenuItem onClick={() => setAreaDialog({ area })}>
                              <Pencil className="size-3.5" />
                              Edit area
                            </DropdownMenuItem>
                            <DropdownMenuSeparator />
                            <DropdownMenuItem
                              className="text-destructive focus:text-destructive"
                              onClick={() => setAreaToDelete(area)}
                            >
                              <Trash2 className="size-3.5" />
                              Delete area
                            </DropdownMenuItem>
                          </DropdownMenuContent>
                        </DropdownMenu>
                      </div>
                    ) : null}
                  </article>
                  );
                })}
              </div>
            )}
          </section>
        </main>
      </div>

      {data ? (
        <>
          <AreaDialog
            open={Boolean(areaDialog)}
            onOpenChange={(open) => {
              if (!open) setAreaDialog(null);
            }}
            districtId={data.id}
            districtName={data.name}
            area={areaDialog?.area ?? null}
            onSaved={async () => {
              await mutate();
            }}
          />

          <DistrictDialog
            open={districtDialogOpen}
            onOpenChange={setDistrictDialogOpen}
            district={data}
            onSaved={async () => {
              await mutate();
            }}
          />

          <ConfirmDialog
            open={Boolean(areaToDelete)}
            onOpenChange={(open) => {
              if (!open) setAreaToDelete(null);
            }}
            title={`Delete ${areaToDelete?.name ?? 'area'}?`}
            description="The area is removed from this district. TJs inside it stay on the network but become unassigned."
            confirmLabel="Delete area"
            loading={deleting}
            onConfirm={confirmDeleteArea}
          />

          <ConfirmDialog
            open={deleteDistrict}
            onOpenChange={setDeleteDistrict}
            title={`Delete ${data.name}?`}
            description="Every area in this district is removed. TJs stay on the national map but become unassigned."
            confirmLabel="Delete district"
            loading={deleting}
            onConfirm={confirmDeleteDistrict}
          />
        </>
      ) : null}
    </div>
  );
}

function AreaMetric({ label, value, tone }: { label: string; value: number; tone: string }) {
  return (
    <div className="rounded-xl border border-white/55 bg-white/45 px-2 py-1.5 dark:border-white/[0.06] dark:bg-white/[0.025]">
      <p className={cn('font-display text-[14px] font-semibold leading-none', tone)}>{value}</p>
      <p className="mt-1 text-[8px] font-semibold uppercase tracking-[0.12em] text-muted-foreground">
        {label}
      </p>
    </div>
  );
}
