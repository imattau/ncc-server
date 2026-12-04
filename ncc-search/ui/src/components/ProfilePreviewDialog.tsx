import { useEffect, useId, useRef, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { nip19 } from 'nostr-tools';
import { BadgeCheck, Check, Copy, ExternalLink, UserRound, X } from 'lucide-react';

import { fetchAuthor, type SearchResult } from '@/lib/api';
import { isLocalMode } from '@/lib/local/client';
import { sanitizeHref } from '@/lib/sanitize';
import { useAuthor } from '@/hooks/useAuthor';

const ACTION_LINK_CLASS =
  'inline-flex items-center gap-1 text-sm font-medium text-blue-700 hover:underline dark:text-blue-400';

function kindLabel(kind: string): string {
  return kind.replace(/-/g, ' ');
}

/**
 * The profile counterpart to ArticlePreviewDialog -- same <dialog> behaviour
 * (Escape, backdrop, scroll lock, mobile sheet), but a much shorter data path.
 *
 * ArticlePreviewDialog has to fetch the whole kind:30023 from relays because
 * the index only keeps the stripped text. A profile is the opposite: the
 * crawler already indexed kind:0, and /search joins it onto every result as
 * `author`, so the header renders instantly from what the caller already has.
 * /author/:pubkey only adds counts and recent items. No event is fetched
 * unless this is a live NIP-50 hit whose author is not indexed yet, in which
 * case useAuthor is the last-resort relay lookup the result rows used to do
 * for every row.
 */
export function ProfilePreviewDialog({
  pubkey,
  initialAuthor,
  open,
  onClose,
}: {
  pubkey: string;
  initialAuthor?: SearchResult['author'];
  open: boolean;
  onClose: () => void;
}) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  const [copied, setCopied] = useState(false);

  // Nothing runs until the dialog opens, and the detail query is skipped
  // entirely in the nsite edition, which has no API and already holds the
  // local profile row behind `initialAuthor`.
  const detail = useQuery({
    queryKey: ['ncc-search', 'author', pubkey],
    queryFn: ({ signal }) => fetchAuthor(pubkey, signal),
    enabled: open && !isLocalMode(),
    staleTime: 60_000,
    retry: 0,
  });

  const headerMissing = !initialAuthor?.name
    && !initialAuthor?.picture
    && !initialAuthor?.about;
  const relayAuthor = useAuthor(open && headerMissing ? pubkey : undefined);
  const metadata = relayAuthor.data?.metadata;

  const profile = detail.data?.profile ?? null;
  const name = initialAuthor?.name
    ?? profile?.name
    ?? metadata?.display_name
    ?? metadata?.name
    ?? null;
  const about = initialAuthor?.about
    ?? profile?.about
    ?? metadata?.about
    ?? null;
  const picture = sanitizeHref(initialAuthor?.picture ?? profile?.picture ?? metadata?.picture);
  // Verified only: initialAuthor.nip05 is the backend's verified handle, and
  // profile.nip05 comes from the same enrichment pass. A raw kind:0 claimed
  // field is deliberately never read here (see adapters/profile.js).
  const nip05 = initialAuthor?.nip05 ?? profile?.nip05 ?? null;
  const website = sanitizeHref(profile?.website ?? metadata?.website);
  const npub = profile?.npub ?? safeNpub(pubkey);
  const njumpHref = npub ? `https://njump.me/${npub}` : null;
  const identity = nip05 ?? (npub ? truncate(npub) : pubkey);
  const displayName = name?.trim() || identity;
  const initial = displayName.slice(0, 1).toUpperCase();
  const counts = detail.data?.counts ?? {};
  const recent = detail.data?.recent ?? [];
  const countEntries = Object.entries(counts)
    .filter(([kind]) => kind !== 'profile')
    .sort((a, b) => b[1] - a[1]);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    if (open && !dialog.open) dialog.showModal();
    else if (!open && dialog.open) dialog.close();
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const previous = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      document.body.style.overflow = previous;
    };
  }, [open]);

  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => setCopied(false), 1500);
    return () => clearTimeout(timer);
  }, [copied]);

  async function copyNpub() {
    if (!npub) return;
    try {
      await navigator.clipboard.writeText(npub);
      setCopied(true);
    } catch {
      // Clipboard can be unavailable (permissions, insecure context); the
      // address stays selectable text either way.
    }
  }

  return (
    <dialog
      ref={dialogRef}
      aria-labelledby={titleId}
      onCancel={(e) => {
        e.preventDefault();
        onClose();
      }}
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
      className="m-auto max-h-[85dvh] w-[min(92vw,34rem)] overflow-hidden rounded-xl border border-border bg-background p-0 text-foreground shadow-2xl backdrop:bg-black/60 max-sm:m-0 max-sm:max-h-none max-sm:w-full max-sm:max-w-none max-sm:rounded-none max-sm:border-0 pointer-coarse:m-0 pointer-coarse:max-h-none pointer-coarse:w-full pointer-coarse:max-w-none pointer-coarse:rounded-none pointer-coarse:border-0"
    >
      <div className="flex max-h-[85dvh] flex-col max-sm:h-dvh max-sm:max-h-none pointer-coarse:h-dvh pointer-coarse:max-h-none">
        <header className="flex shrink-0 items-center gap-2 border-b border-border px-4 py-2.5 sm:px-5">
          <UserRound className="size-4 text-muted-foreground" aria-hidden="true" />
          <span className="text-sm font-medium text-muted-foreground">Profile</span>
          <div className="ml-auto flex items-center gap-3">
            {njumpHref && (
              <a
                href={njumpHref}
                target="_blank"
                rel="noopener noreferrer nofollow"
                aria-label="Open this profile in njump"
                className={ACTION_LINK_CLASS}
              >
                <ExternalLink className="size-3.5" aria-hidden="true" />
                <span className="sm:hidden">njump</span>
                <span className="hidden sm:inline">Open in njump</span>
              </a>
            )}
            <button
              type="button"
              onClick={onClose}
              aria-label="Close profile preview"
              className="rounded p-1.5 text-muted-foreground hover:bg-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
            >
              <X className="size-4" aria-hidden="true" />
            </button>
          </div>
        </header>

        <div className="min-h-0 flex-1 overflow-x-hidden overflow-y-auto overscroll-contain">
          <div className="px-5 py-5 sm:px-6">
            <div className="flex items-start gap-3">
              {picture ? (
                <img
                  src={picture}
                  alt=""
                  loading="lazy"
                  decoding="async"
                  referrerPolicy="no-referrer"
                  className="size-16 shrink-0 rounded-full border border-border bg-accent object-cover"
                />
              ) : (
                <span
                  aria-hidden="true"
                  className="flex size-16 shrink-0 items-center justify-center rounded-full bg-muted text-xl font-semibold text-muted-foreground"
                >
                  {initial}
                </span>
              )}

              <div className="min-w-0">
                <h1 id={titleId} className="text-lg leading-tight font-semibold break-words">
                  {displayName}
                </h1>
                <p className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-sm">
                  <span className="truncate text-emerald-700 dark:text-emerald-400">{identity}</span>
                  {nip05 && (
                    <span
                      className="inline-flex items-center gap-0.5 rounded-full bg-emerald-100 px-1.5 py-0.5 text-[10px] font-medium text-emerald-900 dark:bg-emerald-900/40 dark:text-emerald-300"
                      title="NIP-05 handle verified by the indexer"
                    >
                      <BadgeCheck className="size-3" aria-hidden="true" />
                      verified
                    </span>
                  )}
                </p>
                {npub && (
                  <button
                    type="button"
                    onClick={copyNpub}
                    className="mt-1 inline-flex items-center gap-1 text-xs text-muted-foreground hover:text-foreground"
                    title="Copy npub"
                  >
                    {copied ? <Check className="size-3" aria-hidden="true" /> : <Copy className="size-3" aria-hidden="true" />}
                    {copied ? 'copied' : 'copy npub'}
                  </button>
                )}
              </div>
            </div>

            {about && (
              <p className="mt-4 text-sm leading-relaxed break-words text-foreground/80">{about}</p>
            )}

            {website && (
              <p className="mt-3 text-sm">
                <a
                  href={website}
                  target="_blank"
                  rel="noopener noreferrer nofollow"
                  className={ACTION_LINK_CLASS}
                >
                  <ExternalLink className="size-3.5" aria-hidden="true" />
                  {new URL(website).host}
                </a>
              </p>
            )}

            {detail.isPending && open && !isLocalMode() && (
              <p className="mt-4 text-xs text-muted-foreground">Loading indexed activity…</p>
            )}

            {countEntries.length > 0 && (
              <ul className="mt-4 flex flex-wrap gap-1.5" aria-label="Indexed content by this author">
                {countEntries.map(([kind, count]) => (
                  <li
                    key={kind}
                    className="rounded-full bg-muted px-2 py-0.5 text-xs text-muted-foreground"
                  >
                    {count} {kindLabel(kind)}
                    {count === 1 ? '' : 's'}
                  </li>
                ))}
              </ul>
            )}

            {recent.length > 0 && (
              <div className="mt-5 border-t border-border pt-4">
                <h2 className="text-xs font-medium tracking-wide text-muted-foreground uppercase">
                  Recently indexed
                </h2>
                <ul className="mt-2 space-y-1.5">
                  {recent.map((item) => {
                    const href = sanitizeHref(item.endpoint)
                      ?? (item.kind === 'image' || item.kind === 'video' || item.kind === 'short-video'
                        ? sanitizeHref(item.mediaUrl)
                        : null);
                    const label = item.title?.trim() || item.itemId;
                    return (
                      <li key={`${item.kind}:${item.itemId}`} className="flex min-w-0 items-baseline gap-2 text-sm">
                        <span className="shrink-0 text-xs text-muted-foreground">
                          {kindLabel(item.kind)}
                        </span>
                        {href ? (
                          <a
                            href={href}
                            target="_blank"
                            rel="noopener noreferrer nofollow"
                            className="truncate text-blue-700 hover:underline dark:text-blue-400"
                          >
                            {label}
                          </a>
                        ) : (
                          <span className="truncate text-foreground/80">{label}</span>
                        )}
                      </li>
                    );
                  })}
                </ul>
              </div>
            )}
          </div>
        </div>
      </div>
    </dialog>
  );
}

function safeNpub(pubkey: string): string | null {
  try {
    return nip19.npubEncode(pubkey);
  } catch {
    return null;
  }
}

function truncate(value: string): string {
  return value.length > 20 ? `${value.slice(0, 10)}…${value.slice(-6)}` : value;
}
