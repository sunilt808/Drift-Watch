import { useState, useCallback, useMemo, useRef } from 'react';
import { CheckCircle2, AlertCircle, AlertTriangle, Info, X } from 'lucide-react';
import { ToastContext } from '../hooks/useToast';

const ICONS = {
  ok: CheckCircle2,
  error: AlertCircle,
  warn: AlertTriangle,
  info: Info
};

export default function ToastProvider({ children }) {
  const [toasts, setToasts] = useState([]);
  const idCounter = useRef(0);

  const removeToast = useCallback((id) => {
    setToasts((prev) => prev.filter((t) => t.id !== id));
  }, []);

  const addToast = useCallback(
    (type, message, durationMs = 3600) => {
      if (!message) return;
      idCounter.current += 1;
      const id = idCounter.current;
      setToasts((prev) => [...prev.slice(-3), { id, type, message }]);
      if (durationMs > 0) {
        setTimeout(() => removeToast(id), durationMs);
      }
    },
    [removeToast]
  );

  const api = useMemo(
    () => ({
      addToast,
      success: (msg) => addToast('ok', msg),
      error: (msg) => addToast('error', msg, 5200),
      warn: (msg) => addToast('warn', msg, 4500),
      info: (msg) => addToast('info', msg)
    }),
    [addToast]
  );

  return (
    <ToastContext.Provider value={api}>
      {children}
      <div className="toast-viewport" role="region" aria-label="Notifications" aria-live="polite">
        {toasts.map((t) => {
          const Icon = ICONS[t.type] || Info;
          return (
            <div key={t.id} className={`toast toast-${t.type}`} role="status">
              <Icon size={16} className="toast-icon" />
              <span className="toast-msg">{t.message}</span>
              <button
                type="button"
                className="toast-close"
                aria-label="Dismiss notification"
                onClick={() => removeToast(t.id)}
              >
                <X size={14} />
              </button>
            </div>
          );
        })}
      </div>
    </ToastContext.Provider>
  );
}
