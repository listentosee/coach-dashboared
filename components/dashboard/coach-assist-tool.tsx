'use client';
// disabled-coaches: included — lists disabled coaches so an admin can enable them

import React, { useState, useEffect } from 'react';
import { Button } from '@/components/ui/button';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { Label } from '@/components/ui/label';
import { Input } from '@/components/ui/input';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { supabase } from '@/lib/supabase/client';

interface Coach {
  id: string;
  email: string;
  full_name: string;
  school_name: string;
  is_approved: boolean;
  disabled: boolean;
}

const coachAccessActions = {
  revoke: {
    label: 'Revoke approval',
    description: 'Students will lose dashboard and game access. The coach can still sign in.',
  },
  restore: {
    label: 'Restore approval',
    description: 'Students can use the dashboard and game again. The coach can create student links.',
  },
  disable: {
    label: 'Disable coach',
    description: 'The coach will lose sign-in access and their approval, and will no longer appear in messaging, selectors or counts. Available once the coach has no students or teams.',
  },
  enable: {
    label: 'Enable coach',
    description: 'The coach can sign in again. Restore approval separately to give students access.',
  },
} as const;

type CoachAccessAction = keyof typeof coachAccessActions;

export default function CoachAssistTool() {
  const [coaches, setCoaches] = useState<Coach[]>([]);
  const [selectedCoachId, setSelectedCoachId] = useState<string>('');
  const [isResetting, setIsResetting] = useState(false);
  const [resetResult, setResetResult] = useState<{ type: 'success' | 'error'; message: string; temp?: string } | null>(null);

  const [accessAction, setAccessAction] = useState<CoachAccessAction | null>(null);
  const [changingAccess, setChangingAccess] = useState(false);
  const [accessResult, setAccessResult] = useState<{ error: boolean; message: string } | null>(null);
  const selectedCoach = coaches.find((coach) => coach.id === selectedCoachId);

  useEffect(() => {
    fetchCoaches();
  }, []);

  const fetchCoaches = async () => {
    try {
      const { data, error } = await supabase
        .from('profiles')
        .select('id, email, full_name, school_name, is_approved, disabled_at')
        .eq('role', 'coach')
        .order('full_name');

      if (error) throw error;
      setCoaches((data ?? []).map(({ disabled_at, ...coach }) => ({ ...coach, disabled: Boolean(disabled_at) })));
    } catch (error) {
      console.error('Error fetching coaches:', error);
    }
  };

  // Magic link generation removed.

  const copyToClipboard = async (text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      // You could add a toast notification here
    } catch (error) {
      console.error('Failed to copy to clipboard:', error);
    }
  };

  const resetPassword = async () => {
    if (!selectedCoachId) {
      setResetResult({ type: 'error', message: 'Please select a coach' });
      return;
    }
    setIsResetting(true);
    setResetResult(null);
    try {
      const res = await fetch('/api/admin/reset-coach-password', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ coachId: selectedCoachId })
      })
      const { data, error } = await res.json()
      if (!res.ok || !data) throw new Error(error?.message || 'Failed to reset password')
      setResetResult({ type: 'success', message: 'Temporary password generated. Share securely with the coach.', temp: data.tempPassword })
    } catch (e: any) {
      setResetResult({ type: 'error', message: e.message || 'Failed to reset password' })
    } finally {
      setIsResetting(false)
    }
  }

  const changeAccess = async () => {
    if (!selectedCoach || !accessAction) return;

    setChangingAccess(true);
    setAccessResult(null);
    try {
      const response = await fetch('/api/admin/coach-access', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ coachId: selectedCoach.id, action: accessAction }),
      });
      const { data, error } = await response.json();
      if (!response.ok || !data) throw new Error(error?.message || 'Could not update coach access.');

      setCoaches((current) => current.map((coach) => coach.id === selectedCoach.id
        ? { ...coach, is_approved: data.isApproved, disabled: data.disabled }
        : coach));
      setAccessResult({ error: false, message: 'Coach access updated.' });
    } catch (error) {
      setAccessResult({ error: true, message: error instanceof Error ? error.message : 'Could not update coach access.' });
    } finally {
      setChangingAccess(false);
      setAccessAction(null);
    }
  };

  return (
    <Card>
      <CardHeader>
        <CardTitle>👥 Coach Access Assistant</CardTitle>
      </CardHeader>
      <CardContent className="space-y-4">
        <div className="rounded-md border p-3 text-sm bg-amber-50 border-amber-200 text-amber-900">
          <p className="font-medium mb-1">Instructions</p>
          <ol className="list-decimal ml-5 space-y-1">
            <li>Select the coach and click “Reset Password (Admin)”.</li>
            <li>Copy the temporary password and share it via a secure channel.</li>
            <li>The coach signs in with email + temporary password.</li>
            <li>They are redirected to set a new password before entering the app.</li>
          </ol>
        </div>
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          <div className="space-y-2">
            <label className="text-sm font-medium">Select Coach</label>
            <Select value={selectedCoachId} disabled={changingAccess} onValueChange={(id) => {
              setSelectedCoachId(id);
              setAccessResult(null);
            }}>
              <SelectTrigger aria-label="Select Coach">
                <SelectValue placeholder="Choose a coach..." />
              </SelectTrigger>
              <SelectContent>
                {coaches.map((coach) => (
                  <SelectItem key={coach.id} value={coach.id}>
                    {coach.full_name} - {coach.school_name} ({coach.disabled ? 'Disabled' : coach.is_approved ? 'Approved' : 'Approval required'})
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          {/* Magic-link duration removed */}
        </div>

        <div className="grid grid-cols-1 md:grid-cols-1 gap-2">
          <Button
            onClick={resetPassword}
            disabled={isResetting || !selectedCoachId}
            className="w-full"
            variant="secondary"
          >
            {isResetting ? 'Resetting...' : 'Reset Password (Admin)'}
          </Button>
        </div>
        {selectedCoach && (
          <section aria-label="Coach access" className="space-y-3 rounded-md border p-3">
            <div className="flex items-center gap-2 text-sm">
              <span className="font-medium">Coach access</span>
              <Badge variant="outline">
                {selectedCoach.disabled ? 'Disabled' : selectedCoach.is_approved ? 'Approved' : 'Approval required'}
              </Badge>
            </div>
            <div className="flex flex-wrap gap-2">
              <Button size="sm" variant="outline" onClick={() => setAccessAction('revoke')} disabled={changingAccess || !selectedCoach.is_approved}>
                Revoke approval
              </Button>
              <Button size="sm" variant="outline" onClick={() => setAccessAction('restore')} disabled={changingAccess || selectedCoach.is_approved || selectedCoach.disabled}>
                Restore approval
              </Button>
              <Button size="sm" variant="destructive" onClick={() => setAccessAction('disable')} disabled={changingAccess || selectedCoach.disabled}>
                Disable coach
              </Button>
              <Button size="sm" variant="outline" onClick={() => setAccessAction('enable')} disabled={changingAccess || !selectedCoach.disabled}>
                Enable coach
              </Button>
            </div>
            {accessResult && <p role={accessResult.error ? 'alert' : 'status'} className="text-sm">{accessResult.message}</p>}
          </section>
        )}

        {selectedCoach && (
          <RosterControls key={selectedCoach.id} coach={selectedCoach} onTransferred={(toCoachId, promoted) => {
            setCoaches((current) => current.map((coach) => {
              if (coach.id === selectedCoach.id) return { ...coach, is_approved: false };
              if (promoted && coach.id === toCoachId) return { ...coach, is_approved: true };
              return coach;
            }));
          }} />
        )}

        <Dialog
          open={accessAction !== null}
          onOpenChange={(open) => { if (!open && !changingAccess) setAccessAction(null); }}
        >
          {accessAction && selectedCoach && (
            <DialogContent>
              <DialogHeader>
                <DialogTitle>{coachAccessActions[accessAction].label} for {selectedCoach.full_name}?</DialogTitle>
                <DialogDescription>{coachAccessActions[accessAction].description}</DialogDescription>
              </DialogHeader>
              <DialogFooter>
                <Button variant="outline" onClick={() => setAccessAction(null)} disabled={changingAccess}>Cancel</Button>
                <Button variant={accessAction === 'disable' ? 'destructive' : 'default'} onClick={changeAccess} disabled={changingAccess}>
                  {changingAccess ? 'Updating…' : coachAccessActions[accessAction].label}
                </Button>
              </DialogFooter>
            </DialogContent>
          )}
        </Dialog>

        {resetResult && (
          <Card className={`${resetResult.type === 'success' ? 'border-green-200 bg-green-50' : 'border-red-200 bg-red-50'}`}>
            <CardContent className="pt-6 space-y-2">
              <p className={resetResult.type === 'success' ? 'text-green-800' : 'text-red-800'}>
                {resetResult.message}
              </p>
              {resetResult.temp && (
                <div className="mt-1 p-3 bg-white rounded border">
                  <p className="text-sm text-gray-600 mb-2">Temporary Password:</p>
                  <div className="flex items-center gap-2">
                    <input
                      type="text"
                      value={resetResult.temp}
                      readOnly
                      className="flex-1 p-2 text-sm border rounded bg-gray-50 text-gray-900"
                    />
                    <Button size="sm" onClick={() => copyToClipboard(resetResult.temp!)} variant="outline">Copy</Button>
                  </div>
                  <p className="text-xs text-gray-500 mt-2">
                    Share this securely. The coach must use it to sign in and will be forced to set a new password.
                  </p>
                </div>
              )}
            </CardContent>
          </Card>
        )}
      </CardContent>
    </Card>
  );
}

interface RosterSummary {
  recipients: { id: string; name: string; isActiveAssistant: boolean }[];
  competitorsCount: number;
  teamsCount: number;
  assistant: { id: string; status: 'invited' | 'active'; name: string | null } | null;
}

const rosterEndpoint = '/api/admin/roster-transfer';
const mondayOwedMessage = 'The roster moved. The Monday status update did not go through. Retry.';

async function sendRosterChange<T>(url: string, method: 'POST' | 'DELETE', body: Record<string, string>): Promise<T> {
  const response = await fetch(url, {
    method,
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  const { data, error } = await response.json();
  if (!response.ok || !data) throw new Error(error?.message || 'Could not update the roster.');
  return data;
}

function RosterControls({ coach, onTransferred }: {
  coach: Coach;
  onTransferred: (toCoachId: string, promoted: boolean) => void;
}) {
  const [roster, setRoster] = useState<RosterSummary | null>(null);
  const [revision, setRevision] = useState(0);
  const [dialog, setDialog] = useState<'transfer' | 'end' | null>(null);
  const [recipientId, setRecipientId] = useState('');
  const [confirmation, setConfirmation] = useState('');
  const [busy, setBusy] = useState(false);
  const [retryRecipient, setRetryRecipient] = useState<string | null>(null);
  const [message, setMessage] = useState<{ error: boolean; text: string } | null>(null);
  const recipient = roster?.recipients.find(({ id }) => id === recipientId);

  useEffect(() => {
    const request = new AbortController();
    setRoster(null);
    fetch(`${rosterEndpoint}?from=${encodeURIComponent(coach.id)}`, { signal: request.signal, cache: 'no-store' })
      .then(async (response) => {
        const { data, error } = await response.json();
        if (!response.ok || !data) throw new Error(error?.message || 'Could not load the coach roster.');
        if (!request.signal.aborted) setRoster(data);
      })
      .catch(() => {
        if (!request.signal.aborted) setMessage({ error: true, text: 'Could not load the coach roster.' });
      });
    return () => request.abort();
  }, [coach.id, coach.disabled, revision]);

  async function changeRoster() {
    if (busy || !dialog || !roster) return;
    if (dialog === 'transfer' && (!recipient || confirmation !== 'TRANSFER')) return;
    if (dialog === 'end' && !roster.assistant) return;
    setBusy(true);
    setMessage(null);

    try {
      if (dialog === 'end' && roster.assistant) {
        await sendRosterChange(rosterEndpoint, 'DELETE', { headCoachId: coach.id, linkId: roster.assistant.id });
        setRoster({ ...roster, assistant: null });
        setMessage({ error: false, text: 'Assistant access ended.' });
      } else if (recipient) {
        const result = await sendRosterChange<{ promoted: boolean; mondayPending: boolean }>(
          rosterEndpoint, 'POST', { fromCoachId: coach.id, toCoachId: recipient.id, confirm: confirmation },
        );
        onTransferred(recipient.id, result.promoted);
        setRetryRecipient(result.mondayPending ? recipient.id : null);
        setMessage(result.mondayPending ? null : { error: false, text: 'Roster transferred.' });
        setRoster(null);
      }
      setDialog(null);
      setRevision((current) => current + 1);
    } catch (error) {
      setMessage({ error: true, text: error instanceof Error ? error.message : 'Could not update the roster.' });
    } finally {
      setBusy(false);
    }
  }

  async function retryMonday() {
    if (busy || !retryRecipient) return;
    setBusy(true);
    setMessage(null);
    try {
      const { mondayPending } = await sendRosterChange<{ mondayPending: boolean }>(
        `${rosterEndpoint}?retry=monday`, 'POST', { fromCoachId: coach.id, toCoachId: retryRecipient },
      );
      if (!mondayPending) {
        setRetryRecipient(null);
        setMessage({ error: false, text: 'Monday status updated.' });
      }
    } catch (error) {
      setMessage({ error: true, text: error instanceof Error ? error.message : 'Could not update the Monday status.' });
    } finally {
      setBusy(false);
    }
  }

  function openDialog(action: 'transfer' | 'end') {
    setRecipientId('');
    setConfirmation('');
    setMessage(null);
    setDialog(action);
  }

  return (
    <section aria-label="Roster and assistant" className="space-y-3 rounded-md border p-3 text-sm">
      {roster && (
        <>
          <div className="space-y-1">
            <p className="font-medium">Assistant coach</p>
            {roster.assistant
              ? <div className="flex flex-wrap items-center gap-2">
                <span>{roster.assistant.name ?? 'Assistant coach'}</span>
                <Badge variant="outline">{roster.assistant.status === 'active' ? 'Active' : 'Invited'}</Badge>
              </div>
              : <p className="text-muted-foreground">No assistant assigned</p>}
          </div>
          <p>{roster.competitorsCount} students · {roster.teamsCount} teams</p>
          <div className="flex flex-wrap gap-2">
            {roster.assistant && <Button type="button" size="sm" variant="outline" disabled={busy} onClick={() => openDialog('end')}>End assistant</Button>}
            <Button type="button" size="sm" variant="outline" disabled={busy || (!roster.competitorsCount && !roster.teamsCount) || !roster.recipients.length}
              onClick={() => openDialog('transfer')}>Transfer roster</Button>
          </div>
        </>
      )}
      {!roster && !message && <p role="status" className="text-muted-foreground">Loading roster and assistant…</p>}
      {message && !dialog && <p role={message.error ? 'alert' : 'status'}>{message.text}</p>}
      {retryRecipient && (
        <div className="flex flex-wrap items-center gap-2">
          <p role="status">{mondayOwedMessage}</p>
          <Button type="button" size="sm" variant="outline" disabled={busy} onClick={retryMonday}>Retry</Button>
        </div>
      )}
      <Dialog open={dialog !== null} onOpenChange={(open) => { if (!open && !busy) setDialog(null); }}>
        {dialog && roster && (
          <DialogContent>
            <DialogHeader>
              <DialogTitle>{dialog === 'transfer' ? 'Transfer roster' : 'End assistant access'}</DialogTitle>
              <DialogDescription>
                {dialog === 'end'
                  ? 'Remove this assistant coach? They will lose access to your students and teams right away.'
                  : recipient
                    ? `Move ${roster.competitorsCount} students and ${roster.teamsCount} teams to ${recipient.name}? ${coach.full_name} will lose approval and access to this roster. Type TRANSFER to confirm.`
                    : 'Select the coach who will receive this roster.'}
              </DialogDescription>
            </DialogHeader>
            {dialog === 'transfer' && (
              <div className="space-y-3">
                <div className="space-y-2">
                  <Label htmlFor="roster-transfer-recipient">Recipient</Label>
                  <select id="roster-transfer-recipient" className="w-full rounded-md border border-input bg-background p-2"
                    value={recipientId} onChange={(event) => { setRecipientId(event.target.value); setConfirmation(''); }} disabled={busy}>
                    <option value="">Select a coach</option>
                    {roster.recipients.map(({ id, name, isActiveAssistant }) => <option key={id} value={id}>{name}{isActiveAssistant ? ' (active assistant)' : ''}</option>)}
                  </select>
                </div>
                {recipient && <div className="space-y-2">
                  <Label htmlFor="roster-transfer-confirm">Confirmation</Label>
                  <Input id="roster-transfer-confirm" value={confirmation} onChange={(event) => setConfirmation(event.target.value)} disabled={busy} />
                </div>}
              </div>
            )}
            {message?.error && <p role="alert" className="text-sm">{message.text}</p>}
            <DialogFooter>
              <Button type="button" variant="outline" disabled={busy} onClick={() => setDialog(null)}>Cancel</Button>
              <Button type="button" variant="destructive" disabled={busy || (dialog === 'transfer' && (!recipient || confirmation !== 'TRANSFER'))}
                onClick={changeRoster}>{dialog === 'transfer' ? 'Transfer roster' : 'End assistant'}</Button>
            </DialogFooter>
          </DialogContent>
        )}
      </Dialog>
    </section>
  );
}
