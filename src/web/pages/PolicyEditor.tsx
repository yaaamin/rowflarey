import { useEffect, useState } from "react";
import type { Member, Schema } from "../../shared/types";
import { readable, type TableGrant as Grant } from "../../shared/reader";
import type { BaseRow } from "../../shared/workspaces";
import { api, get } from "../api";
import { Button } from "@base-ui/react/button";
import { Checkbox } from "@base-ui/react/checkbox";
import { Collapsible } from "@base-ui/react/collapsible";
import { Input } from "@base-ui/react/input";
import { Select } from "@base-ui/react/select";
import { Icon, Modal, Spinner } from "../ui";
import styles from "./PolicyEditor.module.css";
import { ErrorLine, useAction } from "./formParts";

function Choice({ children, ...props }: { children: React.ReactNode; checked: boolean; disabled?: boolean; onCheckedChange: (checked: boolean) => void }) {
  return <label className={styles.choice}>
    <Checkbox.Root className={styles.box} {...props}>
      <Checkbox.Indicator><Icon name="check" size={14} /></Checkbox.Indicator>
    </Checkbox.Root>
    <span>{children}</span>
  </label>;
}

function Disclosure({ title, children }: { title: string; children: React.ReactNode }) {
  return <Collapsible.Root className={styles.disclosure}>
    <Collapsible.Trigger className={styles.trigger}>{title}<Icon name="chevron" /></Collapsible.Trigger>
    <Collapsible.Panel><div className="stack">{children}</div></Collapsible.Panel>
  </Collapsible.Root>;
}

interface Policy {
  roles: { id: string; tables: Grant[] }[];
  groups: { id: string; roleId: string; userIds: string[] }[];
  automations: { id: string; version: number }[];
}
interface Current { revision: string | null; version?: number; policy: Policy | null; events: { id: string; action: string; actor_id: string; occurred_at: number }[] }
interface Details { schema: Schema; members: Member[]; current: Current; automations: { id: string; name: string; updatedAt: number }[] }
const toggle = (values: string[], id: string) => values.includes(id) ? values.filter(v => v !== id) : [...values, id];

export function PolicyEditor({ base, close, saved }: { base: BaseRow; close: () => void; saved: () => void }) {
  const path = `/api/bases/${base.id}`;
  const action = useAction();
  const [info, setInfo] = useState<Details>();
  const [policy, setPolicy] = useState<Policy>({ roles: [], groups: [], automations: [] });
  const [roleName, setRoleName] = useState("");
  const [groupName, setGroupName] = useState("");
  const [records, setRecords] = useState<Record<string, string>>({});
  const [confirmed, setConfirmed] = useState(false);
  useEffect(() => {
    void action.run(async () => {
      const [metadata, current, runs] = await Promise.all([get<Pick<Details, "schema" | "members">>(path), get<Current>(`${path}/policy`), get<Pick<Details, "automations">>(`${path}/automations`)]);
      if (current.policy) {
        const roles = current.policy.roles.map(role => ({
          ...role,
          tables: role.tables.map(t => ({
            ...t, fieldIds: t.fieldIds.filter(id => metadata.schema.fields.some(f => f.tableId === t.tableId && f.id === id && readable(f))),
          })).filter(t => t.fieldIds.length),
        }));
        const groups = current.policy.groups.map(g => ({
          ...g, userIds: g.userIds.filter(id => metadata.members.some(m => m.id === id && m.role !== "owner")),
        }));
        const automations = current.policy.automations.filter(g => runs.automations.some(a => a.id === g.id && a.updatedAt === g.version));
        setPolicy({ roles, groups, automations });
      }
      setInfo({ ...metadata, current, automations: runs.automations });
    });
  }, [path]);
  const save = (remove: boolean) => void action.run(async () => {
    const roles = remove ? [] : policy.roles.map(r => ({ ...r, tables: r.tables.map(t => {
      const value = records[JSON.stringify([r.id, t.tableId])];
      if (value === undefined || t.recordIds === "all") return t;
      const ids = value.trim().split(/[,\s]+/).filter(Boolean);
      if (ids.some(v => !/^\d+$/.test(v))) throw new Error("Enter record numbers separated by commas.");
      return { ...t, recordIds: ids.map(Number) };
    }) }));
    if (roles.some(r => !r.tables.length)) throw new Error("Select at least one field for each role or remove the empty role.");
    const revision = info!.current.revision;
    await api("PUT", `${path}/policy`, remove ? { revision, policy: null } : { revision, version: info!.schema.version, policy: { ...policy, roles } });
    saved();
    close();
  });
  return <Modal title={`Data policy for ${base.name}`} onClose={close} width={720}>
    <div className={`stack ${styles.editor}`}>
      <ErrorLine error={action.error} />
      {!info ? action.busy && <Spinner /> : <>
        <p>Owners retain full access. Everyone else loses normal access and needs a group to read selected cells. Private base allowlists still apply. Public links, service accounts, AI fields and unapproved automations pause.</p>
        {info.current.version !== undefined && info.current.version !== info.schema.version && <p role="alert">The schema changed. Review all fields and save to resume reader access.</p>}
        <h3>Read-only roles</h3>
        {policy.roles.map(role => {
          const update = (tableId: string, grant?: Grant) => {
            const tables = role.tables.filter(t => t.tableId !== tableId);
            if (grant?.fieldIds.length) tables.push(grant);
            setPolicy({ ...policy, roles: policy.roles.map(r => r === role ? { ...role, tables } : r) });
          };
          return <fieldset className="stack" key={role.id}><legend>{role.id}</legend>
            {info.schema.tables.map(table => {
              const grant = role.tables.find(t => t.tableId === table.id);
              const key = JSON.stringify([role.id, table.id]);
              return <Disclosure key={table.id} title={`${table.name} · ${grant?.fieldIds.length ?? 0} fields`}>
                {info.schema.fields.filter(f => f.tableId === table.id && readable(f)).map(field => <Choice key={field.id}
                  checked={!!grant?.fieldIds.includes(field.id)} onCheckedChange={() => update(table.id, { tableId: table.id, fieldIds: toggle(grant?.fieldIds ?? [], field.id), recordIds: grant?.recordIds ?? [] })}>
                  {field.name}
                </Choice>)}
                {grant && <><Choice checked={grant.recordIds === "all"} onCheckedChange={checked => {
                  setRecords({ ...records, [key]: "" });
                  update(table.id, { ...grant, recordIds: checked ? "all" : [] });
                }}>All current and future records</Choice>
                {grant.recordIds !== "all" && <label>Record numbers, separated by commas<Input className="input" value={records[key] ?? grant.recordIds.join(", ")} onChange={e => setRecords({ ...records, [key]: e.target.value })} /></label>}
                <Button className="btn" onClick={() => update(table.id)}>Clear table</Button></>}
              </Disclosure>;
            })}
            <Button className="btn" disabled={policy.groups.some(g => g.roleId === role.id)} onClick={() => setPolicy({ ...policy, roles: policy.roles.filter(r => r !== role) })}>Remove role</Button>
          </fieldset>;
        })}
        <div className="row"><Input className="input" placeholder="Role name" aria-label="Role name" value={roleName} onChange={e => setRoleName(e.target.value)} />
          <Button className="btn" disabled={!roleName.trim() || policy.roles.some(r => r.id === roleName.trim())} onClick={() => { setPolicy({ ...policy, roles: [...policy.roles, { id: roleName.trim(), tables: [] }] }); setRoleName(""); }}>Add role</Button></div>
        <h3>Groups</h3>
        {policy.groups.map(group => <fieldset className="stack" key={group.id}><legend>{group.id}</legend>
          <Select.Root value={group.roleId} onValueChange={roleId => {
            if (roleId !== null) setPolicy({ ...policy, groups: policy.groups.map(g => g === group ? { ...g, roleId } : g) });
          }}>
            <Select.Trigger aria-label="Role" className={`input ${styles.trigger}`}>
              <span>Role: <Select.Value /></span><Icon name="chevron" />
            </Select.Trigger>
            <Select.Portal>
              <Select.Positioner className={styles.positioner} sideOffset={4} alignItemWithTrigger={false}>
                <Select.Popup className={styles.popup}>
                  <Select.List>{policy.roles.map(r => <Select.Item key={r.id} value={r.id} className={styles.item}>
                    <Select.ItemText>{r.id}</Select.ItemText><Select.ItemIndicator><Icon name="check" /></Select.ItemIndicator>
                  </Select.Item>)}</Select.List>
                </Select.Popup>
              </Select.Positioner>
            </Select.Portal>
          </Select.Root>
          {info.members.filter(m => m.role !== "owner").map(member => <Choice key={member.id}
            disabled={policy.groups.some(g => g !== group && g.userIds.includes(member.id))} checked={group.userIds.includes(member.id)} onCheckedChange={() => setPolicy({ ...policy, groups: policy.groups.map(g => g === group ? { ...g, userIds: toggle(g.userIds, member.id) } : g) })}>
            {member.email}
          </Choice>)}
          <Button className="btn" onClick={() => setPolicy({ ...policy, groups: policy.groups.filter(g => g !== group) })}>Remove group</Button>
        </fieldset>)}
        <div className="row"><Input className="input" placeholder="Group name" aria-label="Group name" value={groupName} onChange={e => setGroupName(e.target.value)} />
          <Button className="btn" disabled={!policy.roles.length || !groupName.trim() || policy.groups.some(g => g.id === groupName.trim())} onClick={() => { setPolicy({ ...policy, groups: [...policy.groups, { id: groupName.trim(), userIds: [], roleId: policy.roles[0].id }] }); setGroupName(""); }}>Add group</Button></div>
        <h3>Automation identities</h3>
        <p>Approved versions can use the entire base and send data externally. Limited readers receive the full text of notifications, even for fields outside their role. Review recipients and templates before approval.</p>
        {info.automations.map(a => <Choice key={a.id} checked={policy.automations.some(g => g.id === a.id && g.version === a.updatedAt)} onCheckedChange={checked => {
          const automations = policy.automations.filter(g => g.id !== a.id);
          if (checked) automations.push({ id: a.id, version: a.updatedAt });
          setPolicy({ ...policy, automations });
        }}>{a.name}<small>auto:{a.id}</small></Choice>)}
        <Disclosure title="Policy history">
          {info.current.events.length ? info.current.events.map(e => <p key={e.id}>{new Date(e.occurred_at).toLocaleString()} · {e.action} · {e.actor_id}</p>) : <p>No policy changes yet.</p>}
        </Disclosure>
        <Button className="btn btn-primary" disabled={action.busy} onClick={() => save(false)}>Save policy</Button>
        {info.current.revision && <><Choice checked={confirmed} onCheckedChange={setConfirmed}>Restore ordinary access and reactivate eligible public links</Choice>
          <Button className="btn btn-danger" disabled={!confirmed || action.busy} onClick={() => save(true)}>Remove policy</Button></>}
      </>}
    </div>
  </Modal>;
}
