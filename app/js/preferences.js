/** Own the supported accessibility choices and their browser storage format. */
export const DWELL_TIMES_MS = [1000, 1500, 2000];
export const DEFAULTS = { dwellTimeMs: 1500, textSize: 'normal', highContrast: 'off' };
const choices = {
  dwellTimeMs: DWELL_TIMES_MS,
  textSize: ['normal', 'large', 'extra-large'],
  highContrast: ['off', 'on']
};
const storageKeys = {
  dwellTimeMs: 'eyeGaze.dwellTimeMs',
  textSize: 'eyeGaze.textSize',
  highContrast: 'eyeGaze.highContrast'
};

/** Return validated session values. Reading an absent or invalid preference never writes a default. */
export function readPreferences() {
  const values = { ...DEFAULTS };
  for (const [name, key] of Object.entries(storageKeys)) {
    try {
      // Build 1 saved dwell as a millisecond string. Read its original key and
      // validate each choice separately so a damaged appearance value cannot erase it.
      const stored = localStorage.getItem(key);
      values[name] = choices[name].find(choice => String(choice) === stored) ?? DEFAULTS[name];
    } catch {
      // Chrome can deny even read access. The page still has an in-memory default.
    }
  }
  return values;
}

/** Save one explicit choice. Return false when it can only be used in memory. */
export function savePreference(name, value) {
  try {
    localStorage.setItem(storageKeys[name], String(value));
    return true;
  } catch {
    return false;
  }
}

/** Remove only this application's accessibility keys, including malformed saved values. */
export function removeSavedPreferences() {
  let removed = true;
  for (const key of Object.values(storageKeys)) {
    try {
      localStorage.removeItem(key);
    } catch {
      removed = false;
    }
  }
  return removed;
}
