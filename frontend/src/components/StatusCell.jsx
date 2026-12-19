import { Check, AlertTriangle, Lock, Ban, ArrowLeftRight } from 'lucide-react';

function formatPlainValue(cell) {
  if (cell.status === 'null') return 'null';
  if (cell.status === 'empty') return '"" (empty)';
  return String(cell.value);
}

export default function StatusCell({ cell, rowStatus, secretState, env }) {
  if (!cell || cell.status === 'missing') {
    return (
      <td className="cell-td-missing" aria-label={`${env}: Missing`}>
        <div className="cell-badge cell-missing">
          <Ban size={12} /> <span>Missing</span>
        </div>
      </td>
    );
  }

  if (cell.classification === 'secret') {
    const label = secretState === 'differs' ? 'Secret differs' : secretState === 'same' ? 'Secret same' : 'Secret';
    return (
      <td className="cell-td-secret" aria-label={`${env}: ${label}`}>
        <div className="cell-badge cell-secret">
          <Lock size={12} /> <span>{label}</span>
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
  let tdClass = 'cell-td-same';
  let badgeText = 'Same';
  let Icon = Check;

  if (rowStatus === 'type-mismatch') {
    badgeClass = 'cell-type';
    tdClass = 'cell-td-type';
    badgeText = 'Type';
    Icon = AlertTriangle;
  } else if (rowStatus === 'value-diff' || rowStatus === 'missing') {
    badgeClass = 'cell-diff';
    tdClass = 'cell-td-diff';
    badgeText = 'Differs';
    Icon = ArrowLeftRight;
  }

  return (
    <td className={tdClass} aria-label={`${env}: ${badgeText}, value ${formatPlainValue(cell)}`}>
      <div className={`cell-badge ${badgeClass}`}>
        <Icon size={12} /> <span>{badgeText}</span>
      </div>
      <div className="cell-val">{formatPlainValue(cell)}</div>
      <div className="cell-meta">
        {cell.type}
        {cell.typeInferred ? ' (inferred)' : ''}
      </div>
    </td>
  );
}
