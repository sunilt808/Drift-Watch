import { createContext, useContext } from 'react';

export const ToastContext = createContext({
  addToast: () => {},
  success: () => {},
  error: () => {},
  info: () => {},
  warn: () => {}
});

export function useToast() {
  return useContext(ToastContext);
}
