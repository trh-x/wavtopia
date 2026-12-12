const STORAGE_PREFIX = "wavtopia";

// localStorage can throw (e.g. when disabled, in some private browsing modes,
// or when full), so all access is guarded.
function storageKeys(): string[] {
  try {
    return Object.keys(localStorage);
  } catch {
    return [];
  }
}

export const storage = {
  /**
   * Get a value from localStorage with prefixed key
   */
  get: (key: string): string | null => {
    try {
      return localStorage.getItem(`${STORAGE_PREFIX}:${key}`);
    } catch {
      return null;
    }
  },

  /**
   * Set a value in localStorage with prefixed key
   */
  set: (key: string, value: string): void => {
    try {
      localStorage.setItem(`${STORAGE_PREFIX}:${key}`, value);
    } catch (error) {
      console.warn("Unable to write to localStorage:", error);
    }
  },

  /**
   * Remove a value from localStorage with prefixed key
   */
  remove: (key: string): void => {
    try {
      localStorage.removeItem(`${STORAGE_PREFIX}:${key}`);
    } catch {
      // Ignore
    }
  },

  /**
   * Get all keys (without the prefix) that start with the given prefix
   */
  keys: (keyPrefix = ""): string[] => {
    const fullPrefix = `${STORAGE_PREFIX}:${keyPrefix}`;
    return storageKeys()
      .filter((key) => key.startsWith(fullPrefix))
      .map((key) => key.slice(STORAGE_PREFIX.length + 1));
  },

  /**
   * Clear all values with our prefix from localStorage
   */
  clearAll: (): void => {
    storage.keys().forEach((key) => storage.remove(key));
  },

  /**
   * Create a namespaced storage instance with additional prefix
   */
  namespace: (namespace: string) => {
    return {
      get: (key: string) => storage.get(`${namespace}:${key}`),
      set: (key: string, value: string) =>
        storage.set(`${namespace}:${key}`, value),
      remove: (key: string) => storage.remove(`${namespace}:${key}`),
      keys: () =>
        storage
          .keys(`${namespace}:`)
          .map((key) => key.slice(namespace.length + 1)),
      clearNamespace: () => {
        storage.keys(`${namespace}:`).forEach((key) => storage.remove(key));
      },
    };
  },
};
