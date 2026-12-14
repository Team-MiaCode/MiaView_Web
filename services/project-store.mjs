import { openDatabase } from "./database.mjs";
import { randomUuid } from "../renderer/browser-crypto.mjs";

export class ProjectStore {
  constructor(factory = globalThis.indexedDB, name = "miacode.web.projects", onBlocked) {
    this.database = openDatabase(factory, name, 3, ({ oldVersion, target: request }) => {
      const summaries = oldVersion < 2
        ? request.result.createObjectStore("summaries", { keyPath: "id" })
        : request.transaction.objectStore("summaries");
      if (oldVersion < 2) summaries.createIndex("recent", ["recentFlag", "updatedAt"]);
      if (!oldVersion) {
        request.result.createObjectStore("projects", { keyPath: "id" });
        return;
      }
      const projects = request.transaction.objectStore("projects");
      if (oldVersion === 1) {
        projects.openCursor().onsuccess = ({ target }) => {
          const cursor = target.result;
          if (!cursor) return;
          summaries.put(projectSummary(cursor.value));
          cursor.continue();
        };
        return;
      }
      summaries.openCursor().onsuccess = ({ target }) => {
        const cursor = target.result;
        if (!cursor) return;
        const { boundToPath, ...summary } = cursor.value;
        if (boundToPath && !summary.binding) {
          projects.get(summary.id).onsuccess = ({ target }) => {
            cursor.update({ ...summary, binding: projectBinding(target.result?.binding) });
            cursor.continue();
          };
        } else {
          cursor.continue();
        }
      };
    }, onBlocked);
    this.recentReady = this.database.then(() => this.#migrateRecentIdentities());
    void this.recentReady.catch(() => {});
    this.writes = Promise.resolve();
    this.fileSnapshots = new WeakMap();
  }
  async transaction(mode, operation, stores = ["projects"]) {
    const database = await this.database;
    return new Promise((resolve, reject) => {
      const transaction = database.transaction(stores, mode);
      let result;
      const request = operation(transaction, value => { result = value; });
      if (request) request.onsuccess = () => { result = request.result; };
      transaction.oncomplete = () => resolve(result);
      transaction.onabort = () => reject(transaction.error || request?.error);
      transaction.onerror = () => reject(transaction.error || request?.error);
    });
  }
  get(id) { return this.transaction("readonly", tx => tx.objectStore("projects").get(id)); }
  getSummary(id) { return this.transaction("readonly", tx => tx.objectStore("summaries").get(id), ["summaries"]); }
  async list() {
    const records = await this.transaction("readonly", tx => tx.objectStore("projects").getAll());
    return records.sort((a, b) => b.updatedAt - a.updatedAt);
  }
  async listSummaries() {
    const records = await this.transaction("readonly", tx => tx.objectStore("summaries").getAll(), ["summaries"]);
    return records.sort((a, b) => b.updatedAt - a.updatedAt);
  }
  async #migrateRecentIdentities() {
    const groups = [], unassigned = [];
    for (const record of await this.listSummaries()) {
      if (!record.binding) continue;
      if (record.recentProjectId) groups.push(record);
      else unassigned.push(record);
    }
    if (!unassigned.length) return;
    const assignments = new Map();
    for (const record of unassigned) {
      let recentProjectId;
      for (const group of groups) {
        if (await sameProject(record.binding, group.binding)) {
          recentProjectId = group.recentProjectId;
          break;
        }
      }
      if (!recentProjectId) {
        recentProjectId = randomUuid();
        groups.push({ binding: record.binding, recentProjectId });
      }
      assignments.set(record.id, recentProjectId);
    }
    await this.transaction("readwrite", tx => {
      const summaries = tx.objectStore("summaries");
      for (const [id, recentProjectId] of assignments) {
        summaries.get(id).onsuccess = ({ target }) => {
          const current = target.result;
          if (current && !current.recentProjectId) summaries.put({ ...current, recentProjectId });
        };
      }
    }, ["summaries"]);
  }
  async matchingProjects(binding) {
    if (!binding?.fileHandle && !binding?.directoryHandle) return [];
    await this.recentReady;
    const records = await this.listSummaries();
    const matches = await Promise.all(records.map(async record => await sameProject(binding, record.binding) ? record : null));
    return matches.filter(Boolean);
  }
  async findProject(binding) {
    return (await this.matchingProjects(binding))[0];
  }
  async recent() {
    await this.recentReady;
    return this.transaction("readonly", (tx, setResult) => {
      const records = [];
      const projects = new Set();
      setResult(records);
      const range = IDBKeyRange.bound([1, -Infinity], [1, Infinity]);
      tx.objectStore("summaries").index("recent").openCursor(range, "prev").onsuccess = ({ target }) => {
        const cursor = target.result;
        if (!cursor) return;
        const key = recentKey(cursor.value);
        if (!projects.has(key)) records.push(cursor.value);
        projects.add(key);
        if (records.length < 10) cursor.continue();
      };
    }, ["summaries"]);
  }
  put(record) {
    const write = this.writes.then(async () => {
      await this.recentReady;
      const snapshot = await this.snapshotProject(record);
      const binding = projectBinding(snapshot.binding);
      const previous = binding && await this.getSummary(record.id);
      const sameBinding = previous && await sameProject(binding, previous.binding);
      const moved = previous && !sameBinding;
      const matches = binding && !sameBinding ? await this.matchingProjects(binding) : [];
      const recentProjectId = binding ? (sameBinding && previous.recentProjectId)
        || matches.find(match => match.recentProjectId)?.recentProjectId || randomUuid() : undefined;
      return this.transaction("readwrite", tx => {
        const summaries = tx.objectStore("summaries");
        for (const match of matches) {
          if (match.id === snapshot.id || match.recentProjectId === recentProjectId) continue;
          summaries.get(match.id).onsuccess = ({ target }) => {
            if (target.result?.updatedAt === match.updatedAt) {
              summaries.put({ ...target.result, binding: projectBinding(match.binding), recentProjectId });
            }
          };
        }
        summaries.get(record.id).onsuccess = ({ target }) => {
          const recent = moved ? true : target.result?.recent ?? snapshot.recent;
          summaries.put(projectSummary({ ...snapshot, recent }, recentProjectId));
        };
        return tx.objectStore("projects").put(snapshot);
      }, ["projects", "summaries"]);
    });
    this.writes = write.catch(() => {});
    return write;
  }
  async snapshotProject(record) {
    const snapshotFile = file => {
      if (!(file instanceof Blob)) return file;
      let snapshot = this.fileSnapshots.get(file);
      if (!snapshot) {
        // File-backed blobs retain the disk reference until their bytes are read.
        snapshot = file.arrayBuffer().then(bytes => file instanceof File
          ? new File([bytes], file.name, { type: file.type, lastModified: file.lastModified })
          : new Blob([bytes], { type: file.type }));
        this.fileSnapshots.set(file, snapshot);
      }
      return snapshot;
    };
    const inputs = values => values && Promise.all(Object.entries(values).map(async ([kind, file]) => [kind, await snapshotFile(file)])).then(Object.fromEntries);
    const entries = values => values && Promise.all(values.map(async ([path, file]) => [path, await snapshotFile(file)]));
    const [input, savedInput, files, savedFiles, resourceChanges, coverFiles] = await Promise.all([
      inputs(record.input), inputs(record.savedInput), entries(record.files), entries(record.savedFiles), entries(record.resourceChanges),
      record.coverExport?.coverFiles && Promise.all(record.coverExport.coverFiles.map(async asset => ({ ...asset, file: await snapshotFile(asset.file) }))),
    ]);
    return { ...record, input, savedInput, files, savedFiles, resourceChanges,
      ...(record.coverExport ? { coverExport: { ...record.coverExport, coverFiles } } : {}) };
  }
  removeRecent(id) {
    const write = this.writes.then(() => this.recentReady).then(() => this.transaction("readwrite", tx => {
      const summaries = tx.objectStore("summaries"), request = summaries.get(id);
      request.onsuccess = () => {
        const record = request.result;
        if (!record) return;
        const key = recentKey(record);
        if (!record.recentProjectId) { summaries.put({ ...record, recent: false, recentFlag: 0 }); return; }
        summaries.openCursor().onsuccess = ({ target }) => {
          const cursor = target.result;
          if (!cursor) return;
          if (recentKey(cursor.value) === key) cursor.update({ ...cursor.value, recent: false, recentFlag: 0 });
          cursor.continue();
        };
      };
    }, ["summaries"]));
    this.writes = write.catch(() => {});
    return write;
  }
  delete(id) {
    const write = this.writes.then(() => this.transaction("readwrite", tx => {
      tx.objectStore("summaries").delete(id);
      return tx.objectStore("projects").delete(id);
    }, ["projects", "summaries"]));
    this.writes = write.catch(() => {});
    return write;
  }
  async close() { await this.writes; await this.recentReady; (await this.database).close(); }
}

function recentKey({ id, recentProjectId }) {
  return recentProjectId ?? id;
}

function projectBinding(binding) {
  if (!binding || binding.download || !binding.fileHandle && !binding.directoryHandle) return undefined;
  const { filePath, fileHandle, directoryHandle } = binding;
  return { filePath, fileHandle, directoryHandle };
}

async function sameProject(binding, saved) {
  if (!saved) return false;
  try {
    if (binding.fileHandle?.isSameEntry && saved.fileHandle) return await binding.fileHandle.isSameEntry(saved.fileHandle);
    if (!binding.directoryHandle?.isSameEntry || !saved.directoryHandle) return false;
    const relative = path => path?.slice(path.indexOf("/") + 1);
    return Boolean(binding.filePath && saved.filePath && relative(binding.filePath) === relative(saved.filePath)
      && await binding.directoryHandle.isSameEntry(saved.directoryHandle));
  } catch (error) {
    // A stale or malformed stored handle cannot identify this project.
    if (error instanceof TypeError || error instanceof DOMException) return false;
    throw error;
  }
}

function projectSummary({ id, title, filePath, binding, updatedAt, recent, dirty }, recentProjectId) {
  return { id, title, filePath, binding: projectBinding(binding), recentProjectId,
    updatedAt: updatedAt ?? 0, recent, dirty, recentFlag: recent === false ? 0 : 1 };
}
