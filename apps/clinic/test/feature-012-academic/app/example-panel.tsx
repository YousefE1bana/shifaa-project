import type { ReactNode } from 'react';
import styles from './workspace.module.css';

export function ExamplePanel({
  title,
  detail,
  reference,
  alert = false,
  children,
}: {
  title: string;
  detail: string;
  reference?: string;
  alert?: boolean;
  children?: ReactNode;
}) {
  return (
    <div className={styles.example} role={alert ? 'alert' : undefined}>
      <h3>{title}</h3>
      <p>{detail}</p>
      {reference && <bdi>{reference}</bdi>}
      {children}
    </div>
  );
}
