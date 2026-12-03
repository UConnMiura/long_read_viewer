import type {Assembly} from './dataset';
import type {ViewerSession} from './session';

interface ReadHandle extends FileSystemFileHandle {
  queryPermission(options: {mode: 'read'}): Promise<PermissionState>;
  requestPermission(options: {mode: 'read'}): Promise<PermissionState>;
}

type Picker = (options: {multiple: boolean; types: {description: string; accept: Record<string, string[]>}[]}) => Promise<ReadHandle[]>;
export const filePicker = (window as Window & {showOpenFilePicker?: Picker}).showOpenFilePicker?.bind(window);
const handlesByFile = new WeakMap<File, ReadHandle>();
const key = `long-read-viewer.last-session:${new URL('.', location.href).pathname}`;

export interface SourceFile {name: string; size: number; lastModified: number}

export interface DatasetSources<T> {
  assembly: Assembly;
  focus: string;
  featureLabelField: string;
  bams: {bam: T; index: T}[];
  gtf?: T;
  utrs?: {bed: T; pas: T};
}

export interface RecoverySession {
  sources: DatasetSources<SourceFile>;
  view: ViewerSession;
  id: string;
}

export function mapSources<T, R>(source: DatasetSources<T>, map: (file: T) => R): DatasetSources<R> {
  return {
    assembly: source.assembly, focus: source.focus, featureLabelField: source.featureLabelField,
    bams: source.bams.map(({bam, index}) => ({bam: map(bam), index: map(index)})),
    gtf: source.gtf && map(source.gtf),
    utrs: source.utrs && {bed: map(source.utrs.bed), pas: map(source.utrs.pas)},
  };
}

export function sourceFiles<T>(source: DatasetSources<T>): T[] {
  return [...source.bams.flatMap(({bam, index}) => [bam, index]),
    ...(source.gtf ? [source.gtf] : []), ...(source.utrs ? [source.utrs.bed, source.utrs.pas] : [])];
}

export function describeFile({name, size, lastModified}: File): SourceFile {
  return {name, size, lastModified};
}

export function sameFile(file: SourceFile, expected: SourceFile) {
  return file.name === expected.name && file.size === expected.size;
}

export async function pickRememberedFiles(description: string, extensions: string[], multiple = false) {
  const handles = await filePicker!({multiple, types: [{description, accept: {'application/octet-stream': extensions}}]});
  return Promise.all(handles.map(async handle => {
    const file = await handle.getFile();
    handlesByFile.set(file, handle);
    return file;
  }));
}

export function readRecovery(): RecoverySession | undefined {
  try {
    const raw = localStorage.getItem(key);
    return raw ? JSON.parse(raw) as RecoverySession : undefined;
  } catch { return undefined; }
}

export function saveRecovery(recovery: RecoverySession) {
  try {
    localStorage.setItem(key, JSON.stringify(recovery));
    return true;
  } catch { return false; }
}

let database: Promise<IDBDatabase> | undefined;
function withHandleStore<T>(mode: IDBTransactionMode, operation: (store: IDBObjectStore) => IDBRequest<T>) {
  database ??= new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open('long-read-viewer-file-handles', 1);
    request.onupgradeneeded = () => request.result.createObjectStore('sessions');
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
  return database.then(db => new Promise<T>((resolve, reject) => {
    const transaction = db.transaction('sessions', mode);
    const request = operation(transaction.objectStore('sessions'));
    transaction.oncomplete = () => resolve(request.result);
    transaction.onerror = transaction.onabort = () => reject(transaction.error ?? request.error);
  }));
}

export async function rememberHandles(id: string, sources: DatasetSources<File>) {
  const handles = sourceFiles(sources).map(file => handlesByFile.get(file));
  if (!handles.every((handle): handle is ReadHandle => Boolean(handle))) return false;
  await withHandleStore('readwrite', store => store.put({id, handles}, key));
  return true;
}

export function forgetRecovery() {
  try { localStorage.removeItem(key); } catch { /* Storage can be unavailable. */ }
  void withHandleStore('readwrite', store => store.delete(key)).catch(() => {});
}

export async function reopenSources(recovery: RecoverySession) {
  if (!filePicker) return;
  const record: {id: string; handles: ReadHandle[]} | undefined = await withHandleStore('readonly', store => store.get(key));
  const expected = sourceFiles(recovery.sources);
  if (record?.id !== recovery.id || record.handles.length !== expected.length) return;
  const permission = {mode: 'read'} as const;
  const permissions = await Promise.all(record.handles.map(handle => handle.queryPermission(permission)));
  const missing = permissions.indexOf('prompt');
  if (permissions.includes('denied')) return;
  if (missing >= 0) {
    if (await record.handles[missing].requestPermission(permission) !== 'granted') return;
    if (permissions.lastIndexOf('prompt') !== missing) return 'more-permissions' as const;
  }
  const files = await Promise.all(record.handles.map(handle => handle.getFile()));
  if (files.some((file, i) => !sameFile(file, expected[i]) || file.lastModified !== expected[i].lastModified)) return;
  for (const [i, file] of files.entries()) handlesByFile.set(file, record.handles[i]);
  let index = 0;
  return mapSources(recovery.sources, () => files[index++]);
}
