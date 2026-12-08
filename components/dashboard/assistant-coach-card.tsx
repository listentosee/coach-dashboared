'use client';

import React, { useEffect, useState, type FormEvent } from 'react';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, DialogTrigger } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { useActingRoster } from '@/lib/coaches/useActingRoster';

type AssistantLink =
  | { status: 'invited'; email: string }
  | { status: 'active'; name: string | null };

const endpoint = '/api/coaches/assistant';
const notices = {
  invitation_email_failed: 'The invitation email did not go through. Remove the assistant, then designate them again to send another invitation.',
  monday_update_failed: 'The Monday status update did not go through. Remove the assistant, then designate them again to retry the update.',
};

async function readAssistant(signal?: AbortSignal): Promise<AssistantLink | null> {
  const response = await fetch(endpoint, { cache: 'no-store', signal });
  const { data } = await response.json();
  if (!response.ok || !data) throw new Error('Could not load your assistant coach.');
  return data.assistant;
}

export function AssistantCoachCard() {
  const { actor, ownerName, school } = useActingRoster();
  if (actor === 'coach') return <AssistantDesignation />;
  if (actor !== 'assistant') return null;

  // An assistant cannot designate anyone. Their card names the head coach instead.
  return (
    <Card className="bg-meta-card border-meta-border">
      <CardHeader className="p-4 pb-2">
        <CardTitle className="text-lg text-meta-light">Assistant coach</CardTitle>
      </CardHeader>
      <CardContent className="p-4 pt-0">
        <p className="text-sm text-meta-light">
          You are an assistant coach for {ownerName ?? 'your head coach'}{school ? ` at ${school}` : ''}.
        </p>
      </CardContent>
    </Card>
  );
}

function AssistantDesignation() {
  const [link, setLink] = useState<AssistantLink | null>();
  const [email, setEmail] = useState('');
  const [message, setMessage] = useState<string>();
  const [notice, setNotice] = useState<string>();
  const [pending, setPending] = useState(false);
  const [confirmOpen, setConfirmOpen] = useState(false);

  useEffect(() => {
    const request = new AbortController();
    void readAssistant(request.signal).then(setLink).catch(() => {
      if (!request.signal.aborted) setMessage('Could not load your assistant coach.');
    });
    return () => request.abort();
  }, []);

  async function designate(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const address = email.trim();
    if (!address || pending) return;

    setPending(true);
    setMessage(undefined);
    setNotice(undefined);
    try {
      const response = await fetch(endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: address }),
      });
      const { data, error } = await response.json() as {
        data: { status: AssistantLink['status']; notice?: keyof typeof notices } | null;
        error: { message: string } | null;
      };
      if (!response.ok || !data) {
        setMessage(error?.message ?? 'Could not designate the assistant coach.');
        return;
      }
      setNotice(data.notice && notices[data.notice]);
      const committed: AssistantLink = data.status === 'active'
        ? { status: 'active', name: null }
        : { status: 'invited', email: address };
      setLink(await readAssistant().catch(() => committed));
      setEmail('');
    } catch {
      setMessage('Could not designate the assistant coach.');
    } finally {
      setPending(false);
    }
  }

  async function remove() {
    if (pending) return;
    setPending(true);
    setMessage(undefined);
    try {
      const response = await fetch(endpoint, { method: 'DELETE' });
      if (!response.ok) {
        const { error } = await response.json();
        setMessage(error?.message ?? 'Could not remove the assistant coach.');
        return;
      }
      setLink(null);
      setNotice(undefined);
      setConfirmOpen(false);
    } catch {
      setMessage('Could not remove the assistant coach.');
    } finally {
      setPending(false);
    }
  }

  return (
    <Card className="bg-meta-card border-meta-border">
      <CardHeader className="p-4 pb-2">
        <CardTitle className="text-lg text-meta-light">Assistant coach</CardTitle>
      </CardHeader>
      <CardContent className="space-y-3 p-4 pt-0">
        {message && !confirmOpen && <p role="alert" className="text-sm text-red-300">{message}</p>}
        {notice && <p role="status" className="text-sm text-amber-200">{notice}</p>}
        {link === undefined && !message && <p role="status" className="text-sm text-meta-muted">Loading assistant coach…</p>}
        {link === null && (
          <form className="space-y-2" onSubmit={designate}>
            <Label htmlFor="assistant-email" className="text-meta-light text-xs">Assistant email</Label>
            <Input id="assistant-email" className="h-9 bg-meta-card border-meta-border text-meta-light"
              type="email" value={email} onChange={(event) => setEmail(event.target.value)} required />
            <Button type="submit" disabled={pending || !email.trim()}>Designate assistant</Button>
          </form>
        )}
        {link && (
          <>
            <div className="text-sm">
              <p className="font-medium text-meta-light">{link.status === 'active' ? (link.name ?? 'Assistant coach') : link.email}</p>
              <p className="text-meta-muted">{link.status === 'active' ? 'Active' : 'Invited'}</p>
            </div>
            <Dialog open={confirmOpen} onOpenChange={setConfirmOpen}>
              <DialogTrigger asChild>
                <Button type="button" variant="outline" disabled={pending}>Remove assistant</Button>
              </DialogTrigger>
              <DialogContent>
                <DialogHeader>
                  <DialogTitle>Remove assistant</DialogTitle>
                  <DialogDescription>Remove this assistant coach? They will lose access to your students and teams right away.</DialogDescription>
                </DialogHeader>
                {message && <p role="alert" className="text-sm text-red-300">{message}</p>}
                <DialogFooter>
                  <DialogClose asChild><Button type="button" variant="outline">Cancel</Button></DialogClose>
                  <Button type="button" variant="destructive" disabled={pending} onClick={remove}>Confirm removal</Button>
                </DialogFooter>
              </DialogContent>
            </Dialog>
          </>
        )}
      </CardContent>
    </Card>
  );
}
