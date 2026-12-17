import { useEffect, useState, type FormEvent } from 'react';
import { Link } from '@tanstack/react-router';
import type { Member, Role } from '../../shared/types';
import { get, post, type Me } from '../api';
import { Button, DialogPresence, Modal, Spinner } from '../ui';
import { Combobox } from '../Combobox';
import { toast, toastError } from '../toast';
import { ErrorLine, Submit, useAction } from './formParts';
import { PasskeyProof } from './Passkeys';
import styles from './InstanceDirectory.module.css';

const root = '/api/admin/instance';
type Workspace = {
  id: string;
  name: string;
  role: Role | null;
  temporary_role: Role | null;
  expires_at: number | null;
};
type Account = {
  id: string;
  name: string;
  email: string;
  suspended_at: number | null;
  admin_since: number | null;
};
type Audit = {
  id: string;
  actor_id: string;
  target_id: string;
  workspace_id: string | null;
  action: string;
  prior_role: Role | null;
  new_role: Role | null;
  reason: string;
  changed_at: number;
  expires_at: number | null;
};
type Directory = { workspaces: Workspace[]; users: Account[]; audit: Audit[] };
type Change = { workspace: Workspace } | { account: Account };
type Props = {
  oidc?: boolean;
  user: NonNullable<Me['user']>;
  passwords: boolean;
  reload: () => Promise<void>;
};
const date = (ms: number) => new Date(ms).toLocaleString();

export function InstanceDirectory({ user, passwords, oidc, reload }: Props) {
  const [data, setData] = useState<Directory>();
  const [version, setVersion] = useState(0);
  const [error, setError] = useState('');
  const [filter, setFilter] = useState('');
  const [change, setChange] = useState<Change>();
  const [expanded, setExpanded] = useState<string>();
  const refresh = () => {
    setExpanded(undefined);
    setVersion((v) => v + 1);
    void reload().catch(toastError);
  };
  useEffect(() => {
    let live = true;
    setError('');
    get<Directory>(`${root}/directory`)
      .then((value) => {
        if (live) setData(value);
      })
      .catch((e) => {
        if (live) setError(String(e));
      });
    return () => {
      live = false;
    };
  }, [version]);
  useEffect(() => {
    const expiry = data?.workspaces.reduce(
      (next, w) => Math.min(next, w.expires_at ?? Infinity),
      Infinity,
    );
    if (!expiry || !Number.isFinite(expiry)) return;
    const timer = window.setTimeout(
      () => {
        setChange(undefined);
        refresh();
      },
      Math.max(1000, expiry - Date.now() + 100),
    );
    return () => window.clearTimeout(timer);
  }, [data]);
  if (error)
    return (
      <div>
        <ErrorLine error={error} />
        <Button onClick={refresh}>Retry</Button>
      </div>
    );
  if (!data) return <Spinner />;
  const matches = (value: string) =>
    value.toLowerCase().includes(filter.trim().toLowerCase());
  const workspaces = data.workspaces.filter((w) =>
    matches(`${w.name} ${w.id}`),
  );
  const users = data.users.filter((u) => matches(`${u.name} ${u.email}`));
  const names = new Map(data.users.map((u) => [u.id, u.email]));
  const titles = new Map(data.workspaces.map((w) => [w.id, w.name]));
  return (
    <div className="stack">
      <div className="row">
        <input
          className="input grow"
          type="search"
          value={filter}
          aria-label="Search workspaces and accounts"
          placeholder="Search workspaces and accounts"
          onChange={(e) => setFilter(e.target.value)}
        />
        <Button onClick={refresh}>Refresh</Button>
      </div>
      <section className="card section stack">
        <h2>Workspaces · {workspaces.length}</h2>
        <p className="section-desc">
          You can inspect membership without joining. Access to records requires
          a workspace role.
        </p>
        {!workspaces.length && (
          <p
            role="status"
            className="muted"
          >
            {filter.trim() ? 'No matching workspaces.' : 'No workspaces yet.'}
          </p>
        )}
        {workspaces.map((w) => (
          <div
            key={w.id}
            className={styles.entry}
          >
            <div className={styles.row}>
              <div className={styles.identity}>
                <strong>{w.name}</strong>
                <small>{w.id}</small>
                <small>
                  {w.temporary_role
                    ? `${w.temporary_role} until ${date(w.expires_at!)}`
                    : (w.role ?? 'Not a member')}
                </small>
              </div>
              {(w.role || w.temporary_role) && (
                <Link
                  to="/"
                  search={{ ws: w.id }}
                  aria-label={`Open ${w.name}`}
                >
                  Open
                </Link>
              )}
              <Button
                small
                aria-label={`Members of ${w.name}`}
                aria-expanded={expanded === w.id}
                onClick={() =>
                  setExpanded(expanded === w.id ? undefined : w.id)
                }
              >
                Members
              </Button>
              {w.role !== 'owner' && (
                <Button
                  small
                  aria-label={`${w.temporary_role ? 'End access to' : 'Assign myself to'} ${w.name}`}
                  onClick={() => setChange({ workspace: w })}
                >
                  {w.temporary_role ? 'End access' : 'Assign myself'}
                </Button>
              )}
            </div>
            {expanded === w.id && <Memberships id={w.id} />}
          </div>
        ))}
      </section>
      <section className="card section stack">
        <h2>Accounts · {users.length}</h2>
        {!users.length && (
          <p
            role="status"
            className="muted"
          >
            No matching accounts.
          </p>
        )}
        {users.map((account) => (
          <div
            key={account.id}
            className={`${styles.entry} ${styles.row}`}
          >
            <div className={styles.identity}>
              <strong>
                {account.name}
                {account.admin_since !== null && ' · Administrator'}
              </strong>
              <small>{account.email}</small>
              {account.suspended_at !== null && (
                <small>Suspended {date(account.suspended_at)}</small>
              )}
            </div>
            {account.id !== user.id && (
              <Button
                small
                aria-label={`${account.suspended_at !== null ? 'Restore' : 'Suspend'} ${account.email}`}
                onClick={() => setChange({ account })}
              >
                {account.suspended_at !== null ? 'Restore' : 'Suspend'}
              </Button>
            )}
          </div>
        ))}
      </section>
      <section className="card section stack">
        <h2>Recent access history</h2>
        <p className="section-desc">
          The latest 100 administrative access and account changes.
        </p>
        {!data.audit.length && <p>No administrative changes yet.</p>}
        {data.audit.map((event) => (
          <div
            key={event.id}
            className={styles.entry}
          >
            <strong>
              {event.action} ·{' '}
              {event.workspace_id
                ? (titles.get(event.workspace_id) ?? event.workspace_id)
                : (names.get(event.target_id) ?? event.target_id)}
            </strong>
            <small>
              {date(event.changed_at)} ·{' '}
              {names.get(event.actor_id) ?? event.actor_id}
            </small>
            {event.workspace_id && (
              <small>
                Previous role: {event.prior_role ?? 'none'}. New role:{' '}
                {event.new_role ?? 'none'}.
                {event.expires_at && ` Expires ${date(event.expires_at)}.`}
              </small>
            )}
            <div>{event.reason}</div>
          </div>
        ))}
      </section>
      <DialogPresence>
        {change && (
          <ChangeDialog
            oidc={oidc}
            change={change}
            email={user.email}
            passwords={passwords}
            close={() => setChange(undefined)}
            saved={refresh}
          />
        )}
      </DialogPresence>
    </div>
  );
}

function Memberships({ id }: { id: string }) {
  const [members, setMembers] = useState<Member[]>();
  const [error, setError] = useState('');
  useEffect(() => {
    let live = true;
    get<Member[]>(`${root}/directory/${id}/members`)
      .then((value) => {
        if (live) setMembers(value);
      })
      .catch((e) => {
        if (live) setError(String(e));
      });
    return () => {
      live = false;
    };
  }, [id]);
  if (error) return <ErrorLine error={error} />;
  if (!members) return <Spinner />;
  return (
    <ul>
      {members.map((m) => (
        <li key={m.id}>
          {m.name} · {m.email} · {m.role}
        </li>
      ))}
    </ul>
  );
}

function ChangeDialog({
  change,
  email,
  passwords,
  oidc,
  close,
  saved,
}: {
  oidc?: boolean;
  change: Change;
  email: string;
  passwords: boolean;
  close: () => void;
  saved: () => void;
}) {
  const action = useAction();
  const [sent, setSent] = useState(false);
  const [viaPasskey, setViaPasskey] = useState(false);
  const ws = 'workspace' in change ? change.workspace : null;
  const account = 'account' in change ? change.account : null;
  const title = ws
    ? ws.temporary_role
      ? 'End temporary access'
      : 'Assign workspace access'
    : account?.suspended_at === null
      ? 'Suspend account'
      : 'Restore account';
  const granting = !!ws && !ws.temporary_role;
  const roles = [
    ...(!ws?.role ? [{ value: 'viewer', label: 'Viewer' }] : []),
    ...(!ws?.role || ws.role === 'viewer'
      ? [{ value: 'editor', label: 'Editor' }]
      : []),
    { value: 'owner', label: 'Owner' },
  ];
  const [role, setRole] = useState(roles[0].value);
  const [duration, setDuration] = useState('hour');
  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const values = {
      ...Object.fromEntries(new FormData(event.currentTarget)),
      ...(granting ? { role, duration } : {}),
    };
    void action.run(async () => {
      if (ws)
        await post(
          `${root}/directory/${ws.id}/${ws.temporary_role ? 'end' : 'grant'}`,
          values,
        );
      if (account)
        await post(`${root}/users/${account.id}/suspension`, {
          ...values,
          suspended: account.suspended_at === null,
        });
      close();
      toast('Access updated');
      saved();
    });
  };
  return (
    <Modal
      title={title}
      onClose={() => {
        if (!action.busy) close();
      }}
      width={460}
    >
      <form
        className="stack"
        onSubmit={submit}
      >
        <strong>{ws?.name ?? account?.email}</strong>
        {granting && (
          <>
            <label>
              Role
              <Combobox
                className="input"
                aria-label="Role"
                value={role}
                onValueChange={setRole}
                options={roles}
              />
            </label>
            <label>
              Duration
              <Combobox
                className="input"
                aria-label="Duration"
                value={duration}
                onValueChange={setDuration}
                options={[
                  { value: 'hour', label: 'One hour' },
                  { value: 'day', label: 'One day' },
                  { value: 'permanent', label: 'Permanent membership' },
                ]}
              />
            </label>
            <small>
              Temporary access applies only to this session. Permanent
              membership also affects your API tokens.
            </small>
          </>
        )}
        {account?.suspended_at === null && (
          <p>
            Suspension ends all sessions and deletes API tokens. Transfer sole
            ownership before suspending an account.
          </p>
        )}
        <label>
          Reason for the audit log
          <input
            className="input"
            name="reason"
            required
            maxLength={500}
            autoFocus
          />
        </label>
        {!oidc &&
          (viaPasskey ? (
            <>
              <input
                type="hidden"
                name="credential"
                value="passkey"
              />
              <p className="small muted">Confirmed with your passkey.</p>
            </>
          ) : (
            <PasskeyProof
              disabled={action.busy}
              onConfirmed={() => setViaPasskey(true)}
            />
          ))}
        {viaPasskey ? null : oidc ? (
          <>
            <input
              type="hidden"
              name="credential"
              value="oidc"
            />
            <p>
              This action requires a sign-in within the last five minutes.{' '}
              <a
                className="text-link"
                href={`/api/auth/oidc/start?next=${encodeURIComponent(location.pathname + location.search)}`}
              >
                Sign in again
              </a>
            </p>
          </>
        ) : (
          <>
            {!passwords && (
              <Button
                disabled={action.busy}
                onClick={() =>
                  void action.run(async () => {
                    await post('/api/auth/code', { email });
                    setSent(true);
                  })
                }
              >
                {sent ? 'Send another code' : 'Send a code to my email'}
              </Button>
            )}
            <label>
              {passwords ? 'Your current password' : 'Your email code'}
              <input
                className="input"
                name="credential"
                type={passwords ? 'password' : 'text'}
                autoComplete={passwords ? 'current-password' : 'one-time-code'}
                required
              />
            </label>
          </>
        )}
        <ErrorLine error={action.error} />
        <div className="row">
          <Button
            onClick={close}
            disabled={action.busy}
          >
            Cancel
          </Button>
          <Submit busy={action.busy}>{title}</Submit>
        </div>
      </form>
    </Modal>
  );
}
