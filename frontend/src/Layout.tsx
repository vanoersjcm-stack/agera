import { GuidedCallout } from './guided';
import { userContext } from './context';
import { brandLabel } from './suites';
import { createPortal } from 'react-dom';
import { type ReactNode, useEffect, useState } from 'react';
import { setClientFilter, useClientFilter } from './clientFilter';
import { t, useLanguage } from './i18n';

export interface Crumb {
  label: string;
  href?: string;
  /** Sibling records to switch to straight from the breadcrumb (e.g. other stores of the same chain). */
  menu?: Crumb[];
}

function Breadcrumbs({ crumbs }: { crumbs: Crumb[] }) {
  return (
    <nav className="breadcrumbs" aria-label={t("Breadcrumb")}>
      {crumbs.map((c, i) => (
        <span key={`${c.label}-${i}`}>
          {i > 0 && <span className="sep">›</span>}
          {c.menu && c.menu.length > 1 ? (
            <details className="crumb-switch">
              <summary aria-current={i === crumbs.length - 1 ? 'page' : undefined} title={t("Switch")}>{t(brandLabel(c.label))} ▾</summary>
              <div className="crumb-menu" role="menu">
                {c.menu.map((m) => <a key={m.href ?? m.label} role="menuitem" href={m.href} aria-current={m.label === c.label ? 'page' : undefined}>{m.label}</a>)}
              </div>
            </details>
          ) : c.href && i < crumbs.length - 1 ? <a href={c.href}>{t(brandLabel(c.label))}</a> : <span aria-current={i === crumbs.length - 1 ? 'page' : undefined}>{t(brandLabel(c.label))}</span>}
        </span>
      ))}
    </nav>
  );
}

/** Common frame for every view: breadcrumb (Suite › Section › Record), title and page actions. */
export function ViewFrame({
  title,
  subtitle,
  crumbs = [],
  actions,
  children,
}: {
  title: string;
  subtitle?: ReactNode;
  crumbs?: Crumb[];
  actions?: ReactNode;
  children: ReactNode;
}) {
  const crumbSlot = useCrumbSlot();
  useLanguage();
  return (
    <section>
      {crumbs.length > 0 && (crumbSlot ? createPortal(<Breadcrumbs crumbs={crumbs} />, crumbSlot) : <Breadcrumbs crumbs={crumbs} />)}
      <header className="view-header">
        <div>
          <h1>{t(title)}</h1>
          {subtitle && (typeof subtitle === 'string' ? <p className="view-subtitle">{t(subtitle)}</p> : <div className="view-subtitle">{subtitle}</div>)}
        </div>
        {actions && <div className="view-actions">{actions}</div>}
      </header>
      <ClientFilterNote />
      {userContext().scope !== 'external' && <GuidedCallout user={userContext()} />}
      {children}
    </section>
  );
}

export function EmptyState({ title, children, action }: { title: string; children?: ReactNode; action?: ReactNode }) {
  return (
    <div className="empty-state">
      <h2>{t(title)}</h2>
      {children && <p>{children}</p>}
      {action && <div className="empty-actions">{action}</div>}
    </div>
  );
}

/** The action bar under the top bar shows the page breadcrumb (see App). */
function useCrumbSlot(): HTMLElement | null {
  const [slot, setSlot] = useState<HTMLElement | null>(null);
  useEffect(() => setSlot(document.getElementById('actionbar-crumbs')), []);
  return slot;
}

/** Shown on every page while a global client filter is active. */
export function ClientFilterNote() {
  const filter = useClientFilter();
  if (!filter) return null;
  return (
    <p className="client-filter-note">
      {t("Lists show only")} <strong>{filter.name}</strong>. <button className="link-button" onClick={() => setClientFilter(null)}>{t("Show all clients")}</button>
    </p>
  );
}
