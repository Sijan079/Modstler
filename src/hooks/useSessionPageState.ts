import { useCallback, useRef, useState, type Dispatch, type SetStateAction } from "react";

const sessionValues = new Map<string, unknown>();

export function useSessionPageState<T>(key: string, initialValue: T): [T, Dispatch<SetStateAction<T>>] {
  const [value, setValue] = useState<T>(() => sessionValues.has(key) ? sessionValues.get(key) as T : initialValue);
  const latestValue = useRef(value);
  const setSessionValue = useCallback<Dispatch<SetStateAction<T>>>((next) => {
    const resolved = typeof next === "function" ? (next as (value: T) => T)(latestValue.current) : next;
    latestValue.current = resolved;
    sessionValues.set(key, resolved);
    setValue(resolved);
  }, [key]);
  return [value, setSessionValue];
}
