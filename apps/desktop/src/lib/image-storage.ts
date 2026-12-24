/** Keeps the images that were not sent yet, by project. The settings have no room for them. */
export type ImageStorage = {
  read: (root: string) => Promise<readonly Blob[]>;
  write: (root: string, images: readonly Blob[]) => Promise<void>;
};

export function inMemory(): ImageStorage {
  const saved = new Map<string, readonly Blob[]>();
  return {
    read: async (root) => saved.get(root) ?? [],
    write: async (root, images) => void saved.set(root, images),
  };
}

const NAME = "trama";
const DRAFTS = "image-drafts";

export function inIndexedDb(): ImageStorage {
  let opened: Promise<IDBDatabase> | null = null;
  const open = () => {
    opened ??= new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open(NAME, 1);
      request.onupgradeneeded = () => request.result.createObjectStore(DRAFTS);
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    return opened;
  };
  const run = async <T>(
    mode: IDBTransactionMode,
    work: (store: IDBObjectStore) => { readonly result: T },
  ): Promise<T> => {
    const transaction = (await open()).transaction(DRAFTS, mode);
    const request = work(transaction.objectStore(DRAFTS));
    return new Promise((resolve, reject) => {
      transaction.oncomplete = () => resolve(request.result);
      transaction.onabort = () => reject(transaction.error);
    });
  };
  return {
    read: async (root) => (await run<Blob[] | undefined>("readonly", (all) => all.get(root))) ?? [],
    write: async (root, images) => {
      await run<unknown>("readwrite", (all) =>
        images.length > 0 ? all.put([...images], root) : all.delete(root),
      );
    },
  };
}
