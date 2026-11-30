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

interface RevisionResult {
  blossom?: Outcome[];
  relays?: Outcome[];
  eventId?: string;
  importedFrom?: { address: string; eventId: string };
}

type NsiteUpdate =
  | { status: 'available'; eventId: string; createdAt: number; checkedAt: number }
  | { status: 'current'; checkedAt: number }
  | { status: 'unavailable'; checkedAt: number; message: string };

interface Nsite {
  id: string;
  domain: string | null;
  publishing?: boolean;
  pendingDomain?: string | null;
  domainError?: string;
  update?: NsiteUpdate | null;
  active?: RevisionResult & { title?: string; address: string };
  draft?: RevisionResult & { revision: string; status: 'staging' | 'publishing' | 'retryable'; error?: string };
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

export function NsitesPanel({ apiBase, signer }: Props) {
  const [sites, setSites] = useState<Nsite[]>([]);
  const [expandedSite, setExpandedSite] = useState<string | null>(null);
  const [publicIp, setPublicIp] = useState('');
  const [siteId, setSiteId] = useState('');
  const [importAddress, setImportAddress] = useState('');
  const [importId, setImportId] = useState('');
  const [importDomain, setImportDomain] = useState('');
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
      signal: AbortSignal.timeout(/\/(import|upgrade)$/.test(path) ? 130_000 : 45_000),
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

  function chooseFolder(event: ChangeEvent<HTMLInputElement>) {
    setFiles(Array.from(event.target.files ?? []));
  }

  function deploy(event: FormEvent) {
    event.preventDefault();
    void run(async () => {
      const id = siteId.trim();
      if (!SITE_ID.test(id)) throw new Error('Use 1–13 lowercase letters, digits or dashes, ending in a letter or digit.');
      if (!files.length || files.length > 500 || files.some((file) => file.size > 25 * 1024 ** 2)
        || files.reduce((total, file) => total + file.size, 0) > 100 * 1024 ** 2) {
        throw new Error('Choose 1–500 files, up to 25 MiB per file and 100 MiB per build.');
      }
      const entries = files.map((file) => ({
        file, path: file.webkitRelativePath.slice(file.webkitRelativePath.indexOf('/')),
      })).sort((a, b) => a.path < b.path ? -1 : Number(a.path > b.path));
      if (!entries.some(({ path }) => path === '/index.html')) throw new Error('Choose a folder with index.html at its root.');
      setProgress('Hashing build files…');
      const manifest = [];
      for (const { path, file } of entries) manifest.push({ path, size: file.size, hash: await hash(file) });
      const path = '/' + id;
      const { revision, signed } = await request<{ revision: string; signed: boolean }>(
        'PUT', path + '/stage', { title, description, source, files: manifest, domain: buildDomain.trim() },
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
    });
  }

  function importSite(event: FormEvent) {
    event.preventDefault();
    void run(async () => {
      const id = importId.trim();
      if (!SITE_ID.test(id)) throw new Error('Use 1–13 lowercase letters, digits or dashes, ending in a letter or digit.');
      setProgress('Resolving the manifest and verifying the source files…');
      await request('POST', `/${id}/import`, { address: importAddress.trim(), domain: importDomain.trim() });
    });
  }

  function publishDraft(id: string, revision: string) {
    void run(async () => { await request('POST', `/${id}/publish`, { revision }); });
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
            {sites.map(({ id, active, draft, domain, pendingDomain, domainError, update, publishing: sitePublishing }) => {
              const expanded = expandedSite === id;
              const detailsId = `nsite-details-${id}`;
              const updateEventId = update?.status === 'available' ? update.eventId : null;
              const publishableDraft = draft && (draft.status === 'retryable'
                || (draft.status === 'staging' && draft.importedFrom));
              return (
                <article className="nsite-row-group" key={id}>
                  <div className="nsite-row">
                    <div className="nsite-row-identity">
                      <Globe size={17} aria-hidden="true" />
                      <div>
                        <h3>{active?.title || id}</h3>
                        {active?.title && active.title !== id && <small>{id}</small>}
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
                      {!update && active && <span>{active.importedFrom ? 'Source check pending' : 'Published'}</span>}
                      {(sitePublishing || draft?.status === 'publishing') && <span>{draft ? 'Publishing…' : 'Applying domain…'}</span>}
                      {draft?.status === 'retryable' && <span>Publication failed</span>}
                      {draft?.status === 'staging' && <span>{draft.importedFrom ? 'Copy staged' : 'Upload staged'}</span>}
                    </div>
                    <div className="nsite-actions nsite-row-actions">
                      {active?.importedFrom && (
                        <button type="button" className="button-secondary" disabled={busy}
                          onClick={() => checkUpdate(id)}>Check for updates</button>
                      )}
                      {updateEventId && (
                        <button type="button" className="button-primary" disabled={busy || Boolean(draft)}
                          title={draft ? 'Finish the pending deployment before upgrading' : undefined}
                          onClick={() => upgradeSite(id, updateEventId)}>Upgrade</button>
                      )}
                      {publishableDraft && (
                        <button type="button" className="button-primary" disabled={busy}
                          onClick={() => publishDraft(id, draft.revision)}>
                          {draft.status === 'retryable' ? 'Retry publication' : 'Republish'}
                        </button>
                      )}
                      <button type="button" className="button-secondary" aria-expanded={expanded}
                        aria-controls={detailsId} onClick={() => setExpandedSite(expanded ? null : id)}>{expanded ? 'Close details' : domain ? 'Edit domain' : 'Add domain'}</button>
                    </div>
                  </div>
                  <div id={detailsId} className="nsite-row-details" hidden={!expanded}>
                    {active && (
                      <>
                        <p className="nsite-event"><code>{active.address}</code></p>
                        {active.importedFrom && <p className="nsite-event">Copied from <code>{active.importedFrom.address}</code></p>}
                        {update?.status === 'unavailable' && <p>{update.message}</p>}
                        {update && <p>Last checked {new Date(update.checkedAt).toLocaleString()}.</p>}
                        <Reports result={active} />
                      </>
                    )}
                    <form className="nsite-form" onSubmit={(event) => {
                      event.preventDefault();
                      saveDomain(id, (domainDrafts[id] ?? pendingDomain ?? domain ?? '').trim());
                    }}>
                      <label>Public domain<input value={domainDrafts[id] ?? pendingDomain ?? domain ?? ''} onChange={(event) => {
                        const value = event.target.value;
                        setDomainDrafts((previous) => ({ ...previous, [id]: value }));
                      }} placeholder="site.yourdomain.com" required /></label>
                      <p>{!active && 'The domain activates after publication. '}Point the domain’s A record to {publicIp || 'this server’s public IP'} and make TCP 80 and 443 reachable. Caddy issues and renews the certificate.</p>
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
                        <Reports result={draft} />
                      </div>
                    )}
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
          <p>Use the same site ID to update a deployment. Publishing makes the build public.</p>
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
          <p>Copy a site you have permission to republish. Use an existing destination ID to stage an update.</p>
          <button className="button-primary" disabled={busy}>Copy to server</button>
        </form>
      </section>
    </>
  );
}
