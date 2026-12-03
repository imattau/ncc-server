import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex } from '@noble/hashes/utils.js';
import { useCallback, useEffect, useState, type FormEvent, type ChangeEvent } from 'react';
import { Download, Globe, Upload } from 'lucide-react';
import { nip98Authorization, type Nip98Method, type PanelSigner } from '@/lib/nip98';

interface Outcome {
  server?: string;
  relay?: string;
  ok: boolean;
  message: string;
}

interface ImportedFrom {
  address: string;
  eventId?: string;
  createdAt?: number;
  relays?: string[];
  parent?: string;
  origin?: string;
}

interface SiteMetadata {
  title?: string;
  description?: string;
  source?: string;
}

interface RevisionResult {
  revision?: string;
  blossom?: Outcome[];
  relays?: Outcome[];
  eventId?: string;
  metadata?: SiteMetadata;
  importedFrom?: ImportedFrom;
}

type NsiteUpdate =
  | { status: 'available'; eventId: string; createdAt: number; checkedAt: number }
  | { status: 'current'; checkedAt: number }
  | { status: 'unavailable'; checkedAt: number; message: string };

interface LocalBuild {
  revision: string;
  title?: string;
  eventId?: string;
  createdAt?: number;
  activatedAt: number;
}

interface Nsite {
  id: string;
  domain: string | null;
  publishing?: boolean;
  pendingDomain?: string | null;
  domainError?: string;
  update?: NsiteUpdate | null;
  local?: LocalBuild | null;
  active?: RevisionResult & { title?: string; address: string };
  draft?: RevisionResult & { revision: string; status: 'staging' | 'publishing' | 'retryable'; error?: string };
}

interface UpdateDraft {
  files: File[];
  title: string;
  description: string;
  source: string;
  domain: string;
  keepSource: boolean;
}

interface Props {
  apiBase: string;
  signer: PanelSigner;
}

const CHUNK_SIZE = 512 * 1024;
const SITE_ID = /^[a-z0-9-]{0,12}[a-z0-9]$/;
const DIRECTORY_INPUT = { webkitdirectory: '' };
const DOMAIN_LABELS: Record<string, string> = {
  'awaiting-dns': 'Awaiting DNS',
  'awaiting-certificate': 'Awaiting certificate',
  ready: 'HTTPS ready',
};

function message(error: unknown) {
  return error instanceof Error ? error.message : 'Nsite operation failed';
}

async function hash(file: File) {
  return bytesToHex(sha256(new Uint8Array(await file.arrayBuffer())));
}

function encode(bytes: ArrayBuffer) {
  const values = new Uint8Array(bytes);
  let binary = '';
  for (let offset = 0; offset < values.length; offset += 8192) {
    binary += String.fromCharCode(...values.subarray(offset, offset + 8192));
  }
  return btoa(binary);
}

function relayList(value: string) {
  return [...new Set(value.split(/[\s,]+/).map((relay) => relay.trim()).filter(Boolean))];
}

function folderEntries(files: File[]) {
  if (!files.length || files.length > 500 || files.some((file) => file.size > 25 * 1024 ** 2)
    || files.reduce((total, file) => total + file.size, 0) > 100 * 1024 ** 2) {
    throw new Error('Choose 1–500 files, up to 25 MiB per file and 100 MiB per build.');
  }
  const entries = files.map((file) => {
    const slash = file.webkitRelativePath.indexOf('/');
    if (slash < 0) throw new Error('Choose a folder with index.html at its root.');
    return { file, path: file.webkitRelativePath.slice(slash) };
  }).sort((a, b) => a.path < b.path ? -1 : Number(a.path > b.path));
  if (!entries.some(({ path }) => path === '/index.html')) throw new Error('Choose a folder with index.html at its root.');
  return entries;
}

function Reports({ result }: { result: RevisionResult }) {
  const outcomes = [...(result.blossom ?? []), ...(result.relays ?? [])];
  if (!outcomes.length && !result.eventId) return null;
  return (
    <details>
      <summary>Publication results</summary>
      {result.eventId && <p className="nsite-event">Manifest event <code>{result.eventId}</code></p>}
      <ul>{outcomes.map((outcome) => (
        <li key={outcome.server ?? outcome.relay}>
          {outcome.server ?? outcome.relay} — {outcome.ok ? 'OK' : 'Failed'} · {outcome.message}
        </li>
      ))}</ul>
    </details>
  );
}

function defaultUpdateDraft(site: Nsite): UpdateDraft {
  return {
    files: [],
    title: site.local?.title ?? site.active?.title ?? site.id,
    description: site.active?.metadata?.description ?? '',
    source: site.active?.metadata?.source ?? '',
    domain: site.domain ?? site.pendingDomain ?? '',
    keepSource: Boolean(site.active?.importedFrom),
  };
}

function SiteUpdateForm({ site, busy, onUpload }: {
  site: Nsite;
  busy: boolean;
  onUpload: (draft: UpdateDraft) => void;
}) {
  const [draft, setDraft] = useState<UpdateDraft>(() => defaultUpdateDraft(site));
  function change(patch: Partial<UpdateDraft>) {
    setDraft((previous) => ({ ...previous, ...patch }));
  }
  return (
    <form className="nsite-form" onSubmit={(event) => {
      event.preventDefault();
      onUpload(draft);
    }}>
      <h3>Update from local files</h3>
      <label>Replacement build folder<input type="file" multiple {...DIRECTORY_INPUT}
        onChange={(event: ChangeEvent<HTMLInputElement>) => change({ files: Array.from(event.target.files ?? []) })} required /></label>
      <label>Title<input value={draft.title} onChange={(event) => change({ title: event.target.value })} maxLength={1000} /></label>
      <label>Description<input value={draft.description} onChange={(event) => change({ description: event.target.value })} maxLength={1000} /></label>
      <label>Source URL<input type="url" value={draft.source} onChange={(event) => change({ source: event.target.value })} maxLength={1000} /></label>
      <label>Public domain<input value={draft.domain} onChange={(event) => change({ domain: event.target.value })}
        placeholder="site.yourdomain.com" /></label>
      {site.active?.importedFrom && (
        <label className="nsite-check">
          <input type="checkbox" checked={draft.keepSource}
            onChange={(event) => change({ keepSource: event.target.checked })} />
          Keep tracking the copied source
        </label>
      )}
      <p>Uploading replaces any pending build for this site. If Blossom or relay publication fails, use <strong>Use locally</strong> to serve the new build immediately on this node.</p>
      <button className="button-primary" disabled={busy}>Upload update</button>
    </form>
  );
}

function SourceRelaysForm({ relays, busy, onSave }: {
  relays: string[];
  busy: boolean;
  onSave: (value: string) => void;
}) {
  const [value, setValue] = useState(relays.join(', '));
  const automatic = relays.length === 0;
  return (
    <form className="nsite-form" onSubmit={(event) => {
      event.preventDefault();
      onSave(value);
    }}>
      <label>Source relays<input value={value} onChange={(event) => setValue(event.target.value)}
        placeholder="wss://relay.example.com, wss://relay2.example.com" /></label>
      <p>{automatic
        ? 'Automatic: the node publication relays plus the source author’s NIP-65 write relays. Add relays here if the source publishes somewhere else.'
        : 'Add every relay that carries the source manifest. NIP-65 write relays are also checked automatically.'}</p>
      <button className="button-secondary" type="button" disabled={busy} onClick={() => onSave(value)}>Save source relays</button>
    </form>
  );
}

export function NsitesPanel({ apiBase, signer }: Props) {
  const [sites, setSites] = useState<Nsite[]>([]);
  const [expandedSite, setExpandedSite] = useState<string | null>(null);
  const [publicIp, setPublicIp] = useState('');
  const [siteId, setSiteId] = useState('');
  const [importAddress, setImportAddress] = useState('');
  const [importId, setImportId] = useState('');
  const [importDomain, setImportDomain] = useState('');
  const [importRelays, setImportRelays] = useState('');
  const [buildDomain, setBuildDomain] = useState('');
  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [source, setSource] = useState('');
  const [files, setFiles] = useState<File[]>([]);
  const [domainDrafts, setDomainDrafts] = useState<Record<string, string>>({});
  const [domainStatuses, setDomainStatuses] = useState<Record<string, string>>({});
  const [error, setError] = useState('');
  const [progress, setProgress] = useState('');
  const [busy, setBusy] = useState(false);

  const request = useCallback(async <Result,>(method: Nip98Method, path = '', body?: object): Promise<Result> => {
    const url = '/nsites' + path;
    const payload = body === undefined ? undefined : JSON.stringify(body);
    const authorization = await nip98Authorization(signer, apiBase + url, method, payload);
    const response = await fetch('/ncc-api' + url, {
      method,
      headers: {
        Authorization: authorization,
        ...(payload === undefined ? {} : { 'Content-Type': 'application/vnd.ncc.nsite+json' }),
      },
      body: payload,
      cache: 'no-store',
      signal: AbortSignal.timeout(/\/(import|upgrade|activate)$/.test(path) ? 130_000 : 45_000),
    });
    const result = await response.json().catch(() => null);
    if (!response.ok || !result) throw new Error(result?.error || `Nsite request failed (HTTP ${response.status})`);
    return result;
  }, [apiBase, signer]);

  const load = useCallback(() => request<{ sites: Nsite[]; publicIp: string }>('GET'), [request]);
  const update = useCallback((result: Awaited<ReturnType<typeof load>>) => {
    setSites(result.sites);
    setPublicIp(result.publicIp);
  }, []);

  useEffect(() => {
    let active = true;
    void load().then((result) => {
      if (active) update(result);
    }).catch((err: unknown) => {
      if (active) setError(message(err));
    });
    return () => { active = false; };
  }, [load, update]);

  const publishing = sites.some((site) => site.publishing || site.draft?.status === 'publishing');
  useEffect(() => {
    if (!publishing) return;
    // Schedule the next poll after the current one settles, including slow signers.
    let timer: ReturnType<typeof setTimeout>;
    let stopped = false;
    function schedule() {
      timer = setTimeout(() => {
        void load().then((result) => {
          if (!stopped) update(result);
        }).catch((err: unknown) => {
          if (!stopped) setError(message(err));
        }).finally(() => {
          if (!stopped) schedule();
        });
      }, 3500);
    }
    schedule();
    return () => { stopped = true; clearTimeout(timer); };
  }, [publishing, load, update]);

  async function run(action: () => Promise<void>) {
    setBusy(true);
    setError('');
    try {
      await action();
      update(await load());
    } catch (err) {
      setError(message(err));
    } finally {
      setProgress('');
      setBusy(false);
    }
  }

  async function uploadAndPublish(id: string, draft: UpdateDraft, options: { replace?: boolean; keepSource?: boolean }) {
    const entries = folderEntries(draft.files);
    setProgress('Hashing build files…');
    const manifest = [];
    for (const { path, file } of entries) manifest.push({ path, size: file.size, hash: await hash(file) });
    const path = '/' + id;
    const { revision, signed } = await request<{ revision: string; signed: boolean }>(
      'PUT', path + '/stage', {
        title: draft.title, description: draft.description, source: draft.source,
        files: manifest, domain: draft.domain.trim(),
        replace: options.replace, keepSource: options.keepSource,
      },
    );
    for (const [index, { file }] of (signed ? [] : entries).entries()) {
      setProgress(`Uploading file ${index + 1} of ${entries.length}…`);
      for (let offset = 0; offset < file.size; offset += CHUNK_SIZE) {
        const data = encode(await file.slice(offset, offset + CHUNK_SIZE).arrayBuffer());
        await request('PUT', path + '/chunk', { revision, index, offset, data });
      }
    }
    setProgress('Starting publication…');
    await request('POST', path + '/publish', { revision });
  }

  function chooseFolder(event: ChangeEvent<HTMLInputElement>) {
    setFiles(Array.from(event.target.files ?? []));
  }

  function deploy(event: FormEvent) {
    event.preventDefault();
    void run(async () => {
      const id = siteId.trim();
      if (!SITE_ID.test(id)) throw new Error('Use 1–13 lowercase letters, digits or dashes, ending in a letter or digit.');
      await uploadAndPublish(id, {
        files, title, description, source, domain: buildDomain, keepSource: true,
      }, { replace: true, keepSource: true });
    });
  }

  function updateSite(id: string, draft: UpdateDraft) {
    void run(async () => {
      await uploadAndPublish(id, draft, { replace: true, keepSource: draft.keepSource });
    });
  }

  function importSite(event: FormEvent) {
    event.preventDefault();
    void run(async () => {
      const id = importId.trim();
      if (!SITE_ID.test(id)) throw new Error('Use 1–13 lowercase letters, digits or dashes, ending in a letter or digit.');
      setProgress('Resolving the manifest and verifying the source files…');
      await request('POST', `/${id}/import`, {
        address: importAddress.trim(), domain: importDomain.trim(), relays: relayList(importRelays),
      });
    });
  }

  function publishDraft(id: string, revision: string) {
    void run(async () => { await request('POST', `/${id}/publish`, { revision }); });
  }

  function activateBuild(id: string, revision: string) {
    void run(async () => {
      setProgress('Verifying and activating the staged build locally…');
      await request('POST', `/${id}/activate`, { revision });
    });
  }

  function discardDraft(id: string) {
    if (!window.confirm('Discard the pending build? The current published or local build stays live.')) return;
    void run(async () => { await request('DELETE', `/${id}/draft`, {}); });
  }

  function checkUpdate(id: string) {
    void run(async () => {
      setProgress('Checking the source nsite for updates…');
      await request('POST', `/${id}/check-update`, {});
    });
  }

  function upgradeSite(id: string, eventId: string) {
    void run(async () => {
      setProgress('Copying and verifying the updated nsite…');
      await request('POST', `/${id}/upgrade`, { eventId });
    });
  }

  function saveSourceRelays(id: string, value: string) {
    void run(async () => {
      const relays = relayList(value);
      if (!relays.length) throw new Error('Enter at least one source relay.');
      await request('PUT', `/${id}/source-relays`, { relays });
    });
  }

  function saveDomain(id: string, domain: string) {
    void run(async () => {
      await request('PUT', `/${id}/domain`, { domain });
      setDomainDrafts((previous) => {
        const next = { ...previous };
        delete next[id];
        return next;
      });
      setDomainStatuses((previous) => ({ ...previous, [id]: '' }));
    });
  }

  function checkDomain(id: string) {
    void run(async () => {
      const { status } = await request<{ status: string }>('GET', `/${id}/domain`);
      setDomainStatuses((previous) => ({ ...previous, [id]: status }));
    });
  }

  return (
    <>
      <div className="page-heading">
        <div><h1>Nsites</h1><p>Publish a static site under this node’s operator identity.</p></div>
      </div>
      {error && <p className="panel-banner error" role="alert">{error}</p>}
      {progress && <p className="panel-banner" role="status">{progress}</p>}
      {sites.length > 0 && (
        <section className="nsite-installed" aria-labelledby="nsite-installed-heading">
          <div className="section-heading"><h2 id="nsite-installed-heading">Installed sites</h2></div>
          <div className="nsite-list">
            <div className="nsite-row nsite-row-head" aria-hidden="true">
              <span>Site</span><span>Public domain</span><span>Status</span><span>Actions</span>
            </div>
            {sites.map((site) => {
              const {
                id, active, draft, local, domain, pendingDomain, domainError, update, publishing: sitePublishing,
              } = site;
              const expanded = expandedSite === id;
              const detailsId = `nsite-details-${id}`;
              const updateEventId = update?.status === 'available' ? update.eventId : null;
              const publishableDraft = draft && (draft.status === 'retryable'
                || (draft.status === 'staging' && draft.importedFrom));
              const localOnly = Boolean(local && (!active || local.revision !== active.revision));
              const importedFrom = active?.importedFrom ?? draft?.importedFrom;
              const canActivate = Boolean(draft && publishableDraft && (!local || local.revision !== draft.revision));
              const displayTitle = local?.title ?? active?.title ?? id;
              const formKey = `${id}:${active?.eventId ?? ''}:${local?.revision ?? ''}:${draft?.revision ?? ''}`;
              return (
                <article className="nsite-row-group" key={id}>
                  <div className="nsite-row">
                    <div className="nsite-row-identity">
                      <Globe size={17} aria-hidden="true" />
                      <div>
                        <h3>{displayTitle}</h3>
                        {displayTitle !== id && <small>{id}</small>}
                      </div>
                    </div>
                    <div className="nsite-row-domain">
                      {domain ? <a href={`https://${domain}/`} target="_blank" rel="noreferrer">{domain}</a> : <span>No domain</span>}
                      {pendingDomain && <small>Pending: {pendingDomain}</small>}
                      {domain && <small>{DOMAIN_LABELS[domainStatuses[id]] ?? 'HTTPS status unchecked'}</small>}
                    </div>
                    <div className="nsite-row-status" role="status">
                      {update?.status === 'available' && <span className="status-pill"><i />Update available</span>}
                      {update?.status === 'current' && <span>Up to date</span>}
                      {update?.status === 'unavailable' && <span>Source check unavailable</span>}
                      {localOnly && <span className="status-pill"><i />Local build active</span>}
                      {localOnly && <span>Relay publication pending</span>}
                      {!localOnly && !update && active && <span>{active.importedFrom ? 'Source check pending' : 'Published'}</span>}
                      {(sitePublishing || draft?.status === 'publishing') && <span>{draft ? 'Publishing…' : 'Applying domain…'}</span>}
                      {draft?.status === 'retryable' && <span>Publication failed</span>}
                      {draft?.status === 'staging' && <span>{draft.importedFrom ? 'Copy staged' : 'Upload staged'}</span>}
                    </div>
                    <div className="nsite-actions nsite-row-actions">
                      <button type="button" className="button-secondary" aria-expanded={expanded}
                        aria-controls={detailsId} onClick={() => setExpandedSite(expanded ? null : id)}>{expanded ? 'Close details' : 'Update files'}</button>
                      {active?.importedFrom && (
                        <button type="button" className="button-secondary" disabled={busy}
                          onClick={() => checkUpdate(id)}>Check for updates</button>
                      )}
                      {updateEventId && (
                        <button type="button" className="button-primary" disabled={busy || Boolean(draft)}
                          title={draft ? 'Finish or discard the pending deployment before upgrading' : undefined}
                          onClick={() => upgradeSite(id, updateEventId)}>Upgrade</button>
                      )}
                      {canActivate && draft && (
                        <button type="button" className="button-secondary" disabled={busy}
                          onClick={() => activateBuild(id, draft.revision)}>Use locally</button>
                      )}
                      {publishableDraft && draft && (
                        <button type="button" className="button-primary" disabled={busy}
                          onClick={() => publishDraft(id, draft.revision)}>
                          {draft.status === 'retryable' ? 'Retry publication' : 'Republish'}
                        </button>
                      )}
                    </div>
                  </div>
                  <div id={detailsId} className="nsite-row-details" hidden={!expanded}>
                    {active && (
                      <>
                        <p className="nsite-event"><code>{active.address}</code></p>
                        {active.importedFrom && <p className="nsite-event">Copied from <code>{active.importedFrom.address}</code></p>}
                      </>
                    )}
                    {local && (
                      <p className="nsite-event">
                        Local build <code>{local.revision}</code> activated {new Date(local.activatedAt).toLocaleString()}.
                        {localOnly && ' Not yet published to relays.'}
                      </p>
                    )}
                    {update?.status === 'unavailable' && <p>{update.message}</p>}
                    {update && <p>Last checked {new Date(update.checkedAt).toLocaleString()}.</p>}
                    {importedFrom && (
                      <SourceRelaysForm
                        key={`relays-${id}-${(importedFrom.relays ?? []).join('|')}`}
                        relays={importedFrom.relays ?? []}
                        busy={busy}
                        onSave={(value) => saveSourceRelays(id, value)}
                      />
                    )}
                    {active && <Reports result={active} />}
                    <form className="nsite-form" onSubmit={(event) => {
                      event.preventDefault();
                      saveDomain(id, (domainDrafts[id] ?? pendingDomain ?? domain ?? '').trim());
                    }}>
                      <label>Public domain<input value={domainDrafts[id] ?? pendingDomain ?? domain ?? ''} onChange={(event) => {
                        const value = event.target.value;
                        setDomainDrafts((previous) => ({ ...previous, [id]: value }));
                      }} placeholder="site.yourdomain.com" required /></label>
                      <p>{!active && !local && 'The domain activates after publication. '}Point the domain’s A record to {publicIp || 'this server’s public IP'} and make TCP 80 and 443 reachable. Caddy issues and renews the certificate.</p>
                      <div className="nsite-actions">
                        <button className="button-secondary" disabled={busy || sitePublishing || draft?.status === 'publishing'}>Save domain</button>
                        {(domain || pendingDomain) && <>
                          {domain && <button className="button-secondary" type="button" disabled={busy} onClick={() => checkDomain(id)}>Check HTTPS</button>}
                          <button className="button-secondary" type="button" disabled={busy || sitePublishing || draft?.status === 'publishing'} onClick={() => saveDomain(id, '')}>Remove domain</button>
                        </>}
                      </div>
                    </form>
                    {draft && (
                      <div className="nsite-form">
                        {draft.importedFrom && <p className="nsite-event">Staged copy of <code>{draft.importedFrom.address}</code></p>}
                        {draft.status === 'staging' && !draft.importedFrom && <p>Choose the same folder and metadata to resume uploading.</p>}
                        <div className="nsite-actions">
                          <button className="button-secondary" type="button" disabled={busy || sitePublishing || draft.status === 'publishing'}
                            onClick={() => discardDraft(id)}>Discard pending build</button>
                        </div>
                        <Reports result={draft} />
                      </div>
                    )}
                    <SiteUpdateForm
                      key={formKey}
                      site={site}
                      busy={Boolean(busy || sitePublishing || draft?.status === 'publishing')}
                      onUpload={(next) => updateSite(id, next)}
                    />
                  </div>
                  {domainError && <p className="nsite-row-error" role="alert">Could not apply the public domain. {domainError}</p>}
                  {draft?.error && <p className="nsite-row-error" role="alert">{draft.error}</p>}
                </article>
              );
            })}
          </div>
        </section>
      )}
      <section className="settings-card nsite-card">
        <div className="settings-card-title"><Upload size={18} /><h2>Deploy a build</h2></div>
        <form onSubmit={deploy} className="nsite-form">
          <label>Site ID<input value={siteId} onChange={(event) => setSiteId(event.target.value)} required maxLength={13} /></label>
          <label>Title<input value={title} onChange={(event) => setTitle(event.target.value)} maxLength={1000} /></label>
          <label>Description<input value={description} onChange={(event) => setDescription(event.target.value)} maxLength={1000} /></label>
          <label>Source URL<input type="url" value={source} onChange={(event) => setSource(event.target.value)} maxLength={1000} /></label>
          <label>Public domain (optional)<input value={buildDomain} onChange={(event) => setBuildDomain(event.target.value)}
            placeholder="site.yourdomain.com" /></label>
          <label>Built site folder<input type="file" multiple {...DIRECTORY_INPUT} onChange={chooseFolder} required /></label>
          <p>Use the same site ID to update a deployment. A new upload replaces any pending build. If relay publication fails, open the site’s details and use <strong>Use locally</strong>.</p>
          <button className="button-primary" disabled={busy}>Upload and publish</button>
        </form>
      </section>
      <section className="settings-card nsite-card">
        <div className="settings-card-title"><Download size={18} /><h2>Import an existing nsite</h2></div>
        <form onSubmit={importSite} className="nsite-form">
          <label>Nsite address<input value={importAddress} onChange={(event) => setImportAddress(event.target.value)}
            placeholder="nsite://npub…/site-id" required maxLength={160} /></label>
          <label>Destination site ID<input value={importId} onChange={(event) => setImportId(event.target.value)}
            required maxLength={13} /></label>
          <label>Public domain (optional)<input value={importDomain} onChange={(event) => setImportDomain(event.target.value)}
            placeholder="site.yourdomain.com" /></label>
          <label>Source relays (optional)<input value={importRelays} onChange={(event) => setImportRelays(event.target.value)}
            placeholder="wss://relay.example.com, wss://relay2.example.com" /></label>
          <p>Copy a site you have permission to republish. Use an existing destination ID to stage an update. NIP-65 write relays are discovered automatically; add source relays if updates are published elsewhere.</p>
          <button className="button-primary" disabled={busy}>Copy to server</button>
        </form>
      </section>
    </>
  );
}
