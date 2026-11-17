import { useState, type ReactNode } from 'react';
import { Collapsible } from '@/components/ui/Collapsible';
import styles from './charts.module.scss';

/** Collapsed data table behind every chart; rendered only while open. */
export function TableView({ label, children }: { label: ReactNode; children: () => ReactNode }) {
  const [open, setOpen] = useState(false);
  return (
    <Collapsible
      className={styles.tableToggle}
      label={label}
      open={open}
      onToggle={(event) => setOpen(event.currentTarget.open)}
    >
      {open ? <div className={styles.tableScroll}>{children()}</div> : null}
    </Collapsible>
  );
}
