import StatusCell from './StatusCell';

export default function MatrixRow({ row, environments, selected, onSelect }) {
  return (
    <tr
      id={`matrix-row-${row.key}`}
      className={`matrix-row row-${row.rowStatus} ${selected ? 'selected' : ''}`}
      tabIndex={0}
      onClick={() => onSelect(row)}
      onKeyDown={(e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          onSelect(row);
        }
      }}
      aria-label={`Key ${row.key}, status ${row.rowStatus}`}
    >
      <td className="matrix-key-col">
        <div className="matrix-key-text">{row.key}</div>
        <div className="cell-meta">{row.rowStatus}</div>
      </td>
      {environments.map((env) => (
        <StatusCell
          key={env}
          env={env}
          cell={row.cells[env]}
          rowStatus={row.rowStatus}
          secretState={row.secretState}
        />
      ))}
    </tr>
  );
}
