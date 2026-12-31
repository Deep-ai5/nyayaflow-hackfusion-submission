import React, { useCallback, useEffect, useState } from 'react';
import { Eye, EyeOff } from 'lucide-react';
import { api } from '../api/client';
import type { AuthUser, NyayaRole } from '../../../Other_Files/shared/types';
import { SvgShieldSeal, SvgSpinnerArc } from './icons/BespokeIcons';

const NANDED_TALUKAS = [
  'Nanded',
  'Ardhapur',
  'Mudkhed',
  'Bhokar',
  'Umri',
  'Dharmabad',
  'Biloli',
  'Naigaon',
  'Loha',
  'Kandhar',
  'Mukhed',
  'Degloor',
  'Hadgaon',
  'Himayatnagar',
  'Kinwat',
  'Mahur',
];

interface StaffAccessManagerProps {
  currentRole?: NyayaRole;
}

interface RowDraft {
  role: NyayaRole;
  taluka_id: string;
}

function isTalukaAssignable(role: NyayaRole): boolean {
  return role === 'JUNIOR_OFFICER' || role === 'OFFICER';
}

function roleTierMeta(role: NyayaRole): { label: string; badgeClass: string } {
  switch (role) {
    case 'JUNIOR_OFFICER':
      return {
        label: 'Tier 1 · Taluka Jr. Officer',
        badgeClass: 'bg-[#F4F3F0] border-[#D4DFDA] text-[#55544F]',
      };
    case 'OFFICER':
      return {
        label: 'Tier 2 · Officer',
        badgeClass: 'bg-[#F1EFEA] border-[#B2CFCB] text-[#1E1E1C]',
      };
    case 'SUPERVISOR':
      return {
        label: 'Tier 3 · Supervisor',
        badgeClass: 'bg-[#FDF0DA] border-[#FCD34D] text-[#7A4F08]',
      };
    case 'ADMIN':
      return {
        label: 'Tier 4 · Admin / Godview',
        badgeClass: 'bg-[#1E1E1C] border-[#1E1E1C] text-white',
      };
    default:
      return {
        label: role,
        badgeClass: 'bg-[#F4F3F0] border-[#D4DFDA] text-[#55544F]',
      };
  }
}

export const StaffAccessManager: React.FC<StaffAccessManagerProps> = ({
  currentRole = 'ADMIN',
}) => {
  const [users, setUsers] = useState<AuthUser[]>([]);
  const [loading, setLoading] = useState(true);
  const [creating, setCreating] = useState(false);
  const [email, setEmail] = useState('');
  const [fullName, setFullName] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [role, setRole] = useState<NyayaRole>('JUNIOR_OFFICER');
  const [talukaId, setTalukaId] = useState<string>('Nanded');
  const [rowDrafts, setRowDrafts] = useState<Record<string, RowDraft>>({});
  const [savingUserId, setSavingUserId] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);

  const loadUsers = useCallback(async () => {
    setLoading(true);
    try {
      const res = await api.listStaffUsers();
      setUsers(res.items);
      const nextDrafts: Record<string, RowDraft> = {};
      for (const u of res.items) {
        nextDrafts[u.user_id] = {
          role: u.role,
          taluka_id:
            u.taluka_id ?? (u.role === 'JUNIOR_OFFICER' ? 'Nanded' : ''),
        };
      }
      setRowDrafts(nextDrafts);
    } catch (err) {
      setFeedback({
        type: 'err',
        text: err instanceof Error ? err.message : 'Unable to load provisioned accounts.',
      });
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadUsers();
  }, [loadUsers]);

  const handleRoleChange = (nextRole: NyayaRole) => {
    setRole(nextRole);
    if (nextRole === 'JUNIOR_OFFICER' && !talukaId) {
      setTalukaId('Nanded');
    }
  };

  const handleCreateStaff = async (e: React.FormEvent) => {
    e.preventDefault();
    setCreating(true);
    setFeedback(null);
    try {
      const res = await api.createStaffUser({
        email: email.trim(),
        full_name: fullName.trim(),
        password,
        role,
        taluka_id:
          (role === 'JUNIOR_OFFICER' || role === 'OFFICER') && talukaId
            ? talukaId
            : null,
      });
      setEmail('');
      setFullName('');
      setPassword('');
      setTalukaId(role === 'JUNIOR_OFFICER' ? 'Nanded' : '');
      setFeedback({
        type: 'ok',
        text: `Provisioned ${res.user.role} account ${res.user.email}${
          res.user.taluka_id ? ` (scoped to ${res.user.taluka_id})` : ' (district-wide)'
        }.`,
      });
      await loadUsers();
    } catch (err) {
      setFeedback({
        type: 'err',
        text: err instanceof Error ? err.message : 'Failed to create staff account.',
      });
    } finally {
      setCreating(false);
    }
  };

  const handleRowRoleChange = (userId: string, nextRole: NyayaRole) => {
    setRowDrafts((prev) => {
      const current = prev[userId] ?? { role: nextRole, taluka_id: '' };
      return {
        ...prev,
        [userId]: {
          role: nextRole,
          taluka_id:
            nextRole === 'JUNIOR_OFFICER' && !current.taluka_id
              ? 'Nanded'
              : isTalukaAssignable(nextRole)
              ? current.taluka_id
              : '',
        },
      };
    });
  };

  const handleRowTalukaChange = (userId: string, nextTaluka: string) => {
    setRowDrafts((prev) => {
      const current = prev[userId] ?? { role: 'JUNIOR_OFFICER', taluka_id: '' };
      return {
        ...prev,
        [userId]: {
          ...current,
          taluka_id: nextTaluka,
        },
      };
    });
  };

  const handleUpdateStaff = async (u: AuthUser) => {
    const draft = rowDrafts[u.user_id] ?? {
      role: u.role,
      taluka_id: u.taluka_id ?? '',
    };
    const nextTaluka =
      isTalukaAssignable(draft.role) && draft.taluka_id ? draft.taluka_id : null;

    setSavingUserId(u.user_id);
    setFeedback(null);
    try {
      const res = await api.updateStaffUser(u.user_id, {
        role: draft.role,
        taluka_id: nextTaluka,
      });
      setFeedback({
        type: 'ok',
        text: `Updated ${res.user.email} to ${res.user.role}${
          res.user.taluka_id ? ` (${res.user.taluka_id})` : ' (All Talukas)'
        }.`,
      });
      await loadUsers();
    } catch (err) {
      setFeedback({
        type: 'err',
        text: err instanceof Error ? err.message : 'Failed to update staff account.',
      });
    } finally {
      setSavingUserId(null);
    }
  };

  return (
    <div className="pt-2.5 border-t border-[#D4DFDA] space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
        <div className="flex items-center gap-2 font-semibold text-[#1E1E1C]">
          <SvgShieldSeal className="w-4 h-4 text-[#1E1E1C]" />
          <span>
            {currentRole === 'ADMIN'
              ? 'Provision Junior Officer, Officer, Supervisor & Admin Logins'
              : 'Provision Junior Officer & Officer Logins'}
          </span>
        </div>
        <span className="font-mono text-[11px] text-[#55544F]">
          {currentRole === 'ADMIN' ? 'Admin' : 'Supervisor'} Access · Stored hashed with per-user salt
        </span>
      </div>

      {feedback && (
        <div
          className={`px-3.5 py-2 rounded-xl text-xs font-medium border ${
            feedback.type === 'ok'
              ? 'bg-[#DDF1E5] border-[#BFE3CD] text-[#1C7A4C]'
              : 'bg-[#FBE7E1] border-[#F3C4B7] text-[#B23A1E]'
          }`}
        >
          {feedback.text}
        </div>
      )}

      <form onSubmit={handleCreateStaff} className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-6 gap-2.5">
        <input
          type="text"
          required
          minLength={2}
          value={fullName}
          onChange={(e) => setFullName(e.target.value)}
          placeholder="Officer Full Name"
          aria-label="Staff Full Name"
          className="px-3 py-2 rounded-xl bg-white border border-[#DCD9D2] text-xs text-[#1E1E1C] focus:outline-none focus:border-[#1E1E1C]"
        />
        <input
          type="email"
          required
          value={email}
          onChange={(e) => setEmail(e.target.value)}
          placeholder="staff@nanded.gov.in"
          aria-label="Staff Email"
          className="px-3 py-2 rounded-xl bg-white border border-[#DCD9D2] text-xs text-[#1E1E1C] focus:outline-none focus:border-[#1E1E1C]"
        />
        <div className="relative">
          <input
            type={showPassword ? 'text' : 'password'}
            required
            minLength={8}
            autoComplete="new-password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            placeholder="Password (min 8 chars)"
            aria-label="Staff Password"
            className="w-full px-3 pr-9 py-2 rounded-xl bg-white border border-[#DCD9D2] text-xs text-[#1E1E1C] focus:outline-none focus:border-[#1E1E1C]"
          />
          <button
            type="button"
            onClick={() => setShowPassword((v) => !v)}
            aria-label={showPassword ? 'Hide staff password' : 'Show staff password'}
            aria-pressed={showPassword}
            className="absolute inset-y-0 right-0 px-2.5 flex items-center text-dim hover:text-foreground"
          >
            {showPassword ? <EyeOff className="size-3.5" aria-hidden="true" /> : <Eye className="size-3.5" aria-hidden="true" />}
          </button>
        </div>
        <select
          value={role}
          onChange={(e) => handleRoleChange(e.target.value as NyayaRole)}
          aria-label="Staff Role"
          className="px-3 py-2 rounded-xl bg-white border border-[#DCD9D2] text-xs text-[#1E1E1C] focus:outline-none focus:border-[#1E1E1C]"
        >
          <option value="JUNIOR_OFFICER">Junior Officer (Assigned Taluka Only)</option>
          <option value="OFFICER">Officer (District / Optional Taluka)</option>
          {currentRole === 'ADMIN' && (
            <>
              <option value="SUPERVISOR">Supervisor (All 16 Talukas)</option>
              <option value="ADMIN">Admin (Dev Godview)</option>
            </>
          )}
        </select>
        <select
          value={isTalukaAssignable(role) ? talukaId : ''}
          disabled={!isTalukaAssignable(role)}
          required={role === 'JUNIOR_OFFICER'}
          onChange={(e) => setTalukaId(e.target.value)}
          aria-label="Taluka Scope"
          className="px-3 py-2 rounded-xl bg-white border border-[#DCD9D2] text-xs text-[#1E1E1C] focus:outline-none focus:border-[#1E1E1C] disabled:opacity-50"
        >
          {role !== 'JUNIOR_OFFICER' && (
            <option value="">All 16 Talukas (Unscoped)</option>
          )}
          {NANDED_TALUKAS.map((t) => (
            <option key={t} value={t}>
              {t} Taluka Only
            </option>
          ))}
        </select>
        <button
          type="submit"
          disabled={creating}
          className="tactile-btn-primary inline-flex items-center justify-center gap-1.5 px-4 py-2 rounded-full text-xs font-medium disabled:opacity-60"
        >
          {creating && <SvgSpinnerArc className="w-3.5 h-3.5 animate-spin" />}
          <span>Create Account</span>
        </button>
      </form>

      <div className="bg-white rounded-xl border border-[#D4DFDA] overflow-x-auto">
        {loading ? (
          <div className="px-4 py-3 text-xs text-[#55544F]">Loading accounts...</div>
        ) : users.length === 0 ? (
          <div className="px-4 py-3 text-xs text-[#55544F]">
            No local staff accounts provisioned yet.
          </div>
        ) : (
          <table className="w-full text-left text-xs">
            <thead className="border-b border-[#D4DFDA] text-[11px] font-mono text-[#55544F] bg-[#F4F3F0]">
              <tr>
                <th className="px-3 py-2 font-medium">User ID</th>
                <th className="px-3 py-2 font-medium">Name</th>
                <th className="px-3 py-2 font-medium">Email</th>
                <th className="px-3 py-2 font-medium">Role &amp; Tier</th>
                <th className="px-3 py-2 font-medium">Taluka Scope</th>
                <th className="px-3 py-2 font-medium">Manage</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#E8EFEA]">
              {users.map((u) => {
                const tier = roleTierMeta(u.role);
                const canManageRow = u.role !== 'ADMIN' || currentRole === 'ADMIN';
                const draft = rowDrafts[u.user_id] ?? {
                  role: u.role,
                  taluka_id: u.taluka_id ?? '',
                };
                const isSaving = savingUserId === u.user_id;

                return (
                  <tr key={u.user_id}>
                    <td className="px-3 py-2 font-mono text-[11px] text-[#1E1E1C] whitespace-nowrap">
                      {u.user_id}
                    </td>
                    <td className="px-3 py-2 text-[#1E1E1C] whitespace-nowrap">{u.full_name}</td>
                    <td className="px-3 py-2 text-[#55544F]">{u.email}</td>
                    <td className="px-3 py-2 whitespace-nowrap">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className="font-mono font-semibold text-[#1E1E1C]">{u.role}</span>
                        <span
                          className={`inline-flex items-center px-2 py-0.5 rounded-full text-[10px] font-mono border ${tier.badgeClass}`}
                        >
                          {tier.label}
                        </span>
                      </div>
                    </td>
                    <td className="px-3 py-2 text-[#55544F] whitespace-nowrap">
                      {u.taluka_id || 'All Talukas'}
                    </td>
                    <td className="px-3 py-2">
                      {canManageRow ? (
                        <div className="flex flex-wrap items-center gap-1.5">
                          <select
                            aria-label={`Manage role for ${u.email}`}
                            value={draft.role}
                            disabled={isSaving}
                            onChange={(e) =>
                              handleRowRoleChange(u.user_id, e.target.value as NyayaRole)
                            }
                            className="px-2 py-1 rounded-lg bg-white border border-[#DCD9D2] text-[11px] text-[#1E1E1C] focus:outline-none focus:border-[#1E1E1C]"
                          >
                            <option value="JUNIOR_OFFICER">Junior Officer (Assigned Taluka Only)</option>
                            <option value="OFFICER">Officer (District / Optional Taluka)</option>
                            {currentRole === 'ADMIN' ? (
                              <>
                                <option value="SUPERVISOR">Supervisor (All 16 Talukas)</option>
                                <option value="ADMIN">Admin (Dev Godview)</option>
                              </>
                            ) : (
                              u.role === 'SUPERVISOR' && (
                                <option value="SUPERVISOR" disabled>
                                  Supervisor (All 16 Talukas)
                                </option>
                              )
                            )}
                          </select>
                          <select
                            aria-label={`Manage taluka for ${u.email}`}
                            value={isTalukaAssignable(draft.role) ? draft.taluka_id : ''}
                            disabled={isSaving || !isTalukaAssignable(draft.role)}
                            required={draft.role === 'JUNIOR_OFFICER'}
                            onChange={(e) =>
                              handleRowTalukaChange(u.user_id, e.target.value)
                            }
                            className="px-2 py-1 rounded-lg bg-white border border-[#DCD9D2] text-[11px] text-[#1E1E1C] focus:outline-none focus:border-[#1E1E1C] disabled:opacity-50"
                          >
                            {draft.role !== 'JUNIOR_OFFICER' && (
                              <option value="">All 16 Talukas</option>
                            )}
                            {NANDED_TALUKAS.map((t) => (
                              <option key={t} value={t}>
                                {t}
                              </option>
                            ))}
                          </select>
                          <button
                            type="button"
                            disabled={isSaving}
                            onClick={() => void handleUpdateStaff(u)}
                            className="tactile-btn-secondary inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-[11px] font-medium whitespace-nowrap disabled:opacity-60"
                          >
                            {isSaving && <SvgSpinnerArc className="w-3 h-3 animate-spin" />}
                            <span>Save</span>
                          </button>
                        </div>
                      ) : (
                        <span className="text-[11px] font-mono text-[#647874]">
                          Admin Only
                        </span>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
      </div>
    </div>
  );
};
