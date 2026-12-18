import { Check, AlertTriangle, Lock, Ban, ArrowLeftRight } from 'lucide-react';

function formatPlainValue(cell) {
  if (cell.status === 'null') return 'null';
  if (cell.status === 'empty') return '"" (empty)';
  return String(cell.value);
}

export default function StatusCell({ cell, rowStatus, secretState, env }) {
  if (!cell || cell.status === 'missing') {
    return (
      <td className="cell-missing" aria-label={`${env}: missing`}>
        <div className="cell-badge cell-missing">
          <Ban size={13} /> <span>∅ Missing</span>
        </div>
      </td>
    );
  }

  if (cell.classification === 'secret') {
    const label = secretState === 'differs' ? '🔒 Secret differs' : secretState === 'same' ? '🔒 Secret same' : '🔒 Secret';
    return (
      <td aria-label={`${env}: ${label}`}>
        <div className="cell-badge cell-secret">
          <Lock size={13} /> <span>{label}</span>
        </div>
        <div className="cell-val">{cell.preview || '••••'}</div>
        <div className="cell-meta">
          {cell.type}
          {cell.typeInferred ? ' (inferred)' : ''}
        </div>
      </td>
    );
  }

  let badgeClass = 'cell-same';
  let badgeText = '✓ Same';
  let Icon = Check;

  if (rowStatus === 'type-mismatch') {
    badgeClass = 'cell-type';
    badgeText = '⚠ Type';
    Icon = AlertTriangle;
  } else if (rowStatus === 'value-diff' || rowStatus === 'missing') {
    badgeClass = 'cell-diff';
    badgeText = '≠ Differs';
    Icon = ArrowLeftRight;
  }

  return (
    <td aria-label={`${env}: ${badgeText}, value ${formatPlainValue(cell)}`}>
      <div className={`cell-badge ${badgeClass}`}>
        <Icon size={13} /> <span>{badgeText}</span>
      </div>
      <div className="cell-val">{formatPlainValue(cell)}</div>
      <div className="cell-meta">
        {cell.type}
        {cell.typeInferred ? ' (inferred)' : ''}
      </div>
    </td>
  );
}
