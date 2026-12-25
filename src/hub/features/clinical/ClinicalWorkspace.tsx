import { PerformedServices } from '../whogot/PerformedServices';
import { patientRecordChanged } from '../patient-360/patient-record-changed';
import { useEffect, useRef, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { supabase } from '@/integrations/supabase/client';
import type { Tables } from '@/integrations/supabase/types';
import { useAuth } from '@/hub/contexts/auth-context';
import { canSignNotes } from '@/hub/lib/roles';
import { practiceAddress } from '@/config/practice';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { AlertDialog, AlertDialogContent, AlertDialogHeader, AlertDialogTitle, AlertDialogDescription, AlertDialogFooter, AlertDialogCancel, AlertDialogAction } from '@/components/ui/alert-dialog';
import { ChevronDown } from 'lucide-react';
import { cn } from '@/lib/utils';
import { encounterDraft, newEncounter, denverDateTime, denverInstant, errorText, missingToSign, type EncounterDraft } from './editor-state';
import { useClinicalEncounters } from './queries';
import { findSaved, sendingNew, type UnconfirmedSave } from './unconfirmed-save';
import { outcomeUnknown } from '../../lib/plain-error';
import { ANCHOR_OFFSET, recordAnchor } from '../patient-360/model';
import { Section360 } from '../patient-360/Section360';
import { PatientProblems } from './PatientProblems';
import { ClinicalDictationAudio } from './dictation/audio/ClinicalDictationAudio';
import { ClinicalDictationReview } from './dictation/ClinicalDictationReview';
import { ClinicalNoteDrafts } from './templates/ClinicalNoteDrafts';
import { PatientCallDrafts } from './call-drafts/PatientCallDrafts';

import { AppointmentDictation } from './appointment-dictation/AppointmentDictation';
import { EncounterAppointmentPlan } from './appointment-dictation/EncounterAppointmentPlan';
import { prepareAppointmentDictation } from './appointment-dictation/api';
import type { AppointmentDictationContext, AppointmentEntryMode } from './appointment-dictation/model';

interface ClinicalWorkspaceProps {
  /** A link asked for a new note or one saved note. `linkKey` changes each time a link is followed. */
  startNew?: boolean; recordId?: string | null; linkKey?: string; onNewStarted?: () => void;
  petId: string; clientId?: string; appointmentId?: string | null; appointmentMode?: AppointmentEntryMode; disabled?: boolean; onDirtyChange?: (dirty: boolean) => void;
}
const dateTime = (value: string) => new Intl.DateTimeFormat('en-US', { timeZone: 'America/Denver', dateStyle: 'medium', timeStyle: 'short' }).format(new Date(value));

export function ClinicalWorkspace({ petId, clientId, appointmentId = null, appointmentMode = 'dictation', disabled = false, onDirtyChange, startNew = false, recordId = null, linkKey = '', onNewStarted }: ClinicalWorkspaceProps) {
  const { session, hasRole } = useAuth();
  const cache = useQueryClient();
  const encounters = useClinicalEncounters(petId);
  const [appointmentBusy, setAppointmentBusy] = useState(false);
  const [confirmedAppointment, setConfirmedAppointment] = useState<AppointmentDictationContext | null>(null);
  const recorderSection = useRef<HTMLDivElement>(null);
  const encounterHeading = useRef<HTMLHeadingElement>(null);
  const [record, setRecord] = useState<Tables<'clinical_encounters'> | null>(null);
  const [draft, setDraft] = useState<EncounterDraft | null>(null);
  const [baseline, setBaseline] = useState('');
  const [addendum, setAddendum] = useState('');
  const [problemDirty, setProblemDirty] = useState(false);
  const [serviceDirty, setServiceDirty] = useState(false);
  const [dictationDirty, setDictationDirty] = useState(false);
  const [dictationBusy, setDictationBusy] = useState(false);
  const [audioDirty, setAudioDirty] = useState(false);
  const [audioBusy, setAudioBusy] = useState(false);
  const [noteDirty, setNoteDirty] = useState(false);
  const [noteBusy, setNoteBusy] = useState(false);
  const [callDirty, setCallDirty] = useState(false);
  const [callBusy, setCallBusy] = useState(false);
  const assistanceDirty = dictationDirty || audioDirty || noteDirty || callDirty;
  const assistanceBusy = dictationBusy || audioBusy || noteBusy || callBusy;
  const [busy, setBusy] = useState(false);
  const busyRef = useRef(false);
  // A new note or addendum that was sent but not confirmed. Checked before sending again.
  const sentNote = useRef<UnconfirmedSave<EncounterDraft> | null>(null);
  const sentAddendum = useRef<UnconfirmedSave<{ encounter_id: string; content: string }> | null>(null);
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  const [confirmSign, setConfirmSign] = useState(false);
  const [offered, setOffered] = useState<Tables<'clinical_encounters'> | null>(null);
  const [linkNotice, setLinkNotice] = useState('');
  const [helpersOpen, setHelpersOpen] = useState(false);
  const handledLink = useRef('');
  const focusTarget = useRef<'text' | 'offer' | 'notice' | null>(null);
  const subjective = useRef<HTMLTextAreaElement>(null);
  const offer = useRef<HTMLDivElement>(null);
  const notice = useRef<HTMLParagraphElement>(null);
  const dirty = !!draft && JSON.stringify(draft) !== baseline;
  const unsaved = appointmentBusy || dirty || !!addendum.trim() || problemDirty || serviceDirty || assistanceDirty || busy;
  useEffect(() => {
    onDirtyChange?.(unsaved);
    return () => onDirtyChange?.(false);
  }, [onDirtyChange, unsaved]);
  const signed = record?.status === 'signed';
  // Recording, recovery and unreviewed drafts must stay in sight once they start.
  useEffect(() => { if (assistanceDirty || assistanceBusy || (appointmentId && appointmentMode === 'dictation')) setHelpersOpen(true); }, [assistanceDirty, assistanceBusy, appointmentId, appointmentMode]);
  const helpersShown = helpersOpen || assistanceDirty || assistanceBusy;
  const addenda = useQuery({ queryKey: ['clinical-addenda', record?.id], enabled: !!record, queryFn: async () => {
    const { data, error } = await supabase.from('clinical_addenda').select('*').eq('encounter_id', record!.id).order('created_at');
    if (error) throw error;
    return data;
  } });
  const authors = useQuery({ queryKey: ['clinical-authors'], queryFn: async () => {
    const { data, error } = await supabase.from('profiles').select('id, full_name');
    if (error) throw error;
    return data;
  } });
  const author = (id: string | null) => authors.data?.find(person => person.id === id)?.full_name || (id ? `Staff ${id}` : 'Unknown staff');
  const select = (row: Tables<'clinical_encounters'> | null) => {
    if (appointmentBusy || busy || serviceDirty || assistanceBusy || ((dirty || addendum.trim() || assistanceDirty) && !window.confirm('Discard unsaved clinical changes?'))) return false;
    const next = row ? encounterDraft(row) : newEncounter();
    setConfirmedAppointment(null); sentNote.current = null; sentAddendum.current = null;
    setRecord(row); setDraft(next); setBaseline(JSON.stringify(next)); setAddendum(''); setError(''); setMessage(''); setOffered(null); setLinkNotice('');
    return true;
  };
  const openNote = (row: Tables<'clinical_encounters'> | null) => { if (select(row)) focusTarget.current = 'text'; };
  const startNote = () => {
    const today = denverDateTime(new Date()).slice(0, 10);
    const saved = encounters.data?.find(row => row.status === 'draft' && denverDateTime(row.visit_at).slice(0, 10) === today);
    if (saved) { setOffered(saved); setLinkNotice(''); focusTarget.current = 'offer'; } else openNote(null);
  };
  const adopt = (row: Tables<'clinical_encounters'>, sourceChanged = false) => {
    const next = encounterDraft(row);
    setRecord(row); setDraft(next); setBaseline(JSON.stringify(next));
    void cache.invalidateQueries({ queryKey: ['clinical-encounters', petId] });
    if (sourceChanged) void patientRecordChanged(cache, petId);
  };
  const run = async (action: () => Promise<void>) => {
    if (appointmentBusy || busyRef.current || assistanceDirty || assistanceBusy) return;
    if (!session?.user.id) { setError('Sign in to save clinical records.'); return; }
    busyRef.current = true; setBusy(true); setError(''); setMessage('');
    try { await action(); } catch (error) { setError(errorText(error)); }
    finally { busyRef.current = false; setBusy(false); }
  };
  const save = () => run(async () => {
    if (!draft) return;
    const values = { ...draft, visit_at: denverInstant(draft.visit_at) };
    let target = record;
    if (!target && sentNote.current) {
      // The reply to the first save was lost. Find out whether it was saved before sending again.
      const { data, error } = await supabase.from('clinical_encounters').select('*').eq('pet_id', petId).eq('created_by', session!.user.id)
        .eq('visit_at', sentNote.current.text.visit_at).order('created_at', { ascending: false }).limit(20);
      if (error) throw error;
      target = findSaved(sentNote.current, data, session!.user.id) ?? null;
      if (target && findSaved({ text: values, known: new Set() }, [target], session!.user.id)) {
        sentNote.current = null; adopt(target, true); setMessage('Draft saved.'); return;
      }
    }
    if (!target) sentNote.current = sendingNew(values, encounters.data ?? []);
    const { data, error } = await supabase.rpc('save_clinical_encounter', {
      p_id: target?.id ?? null, p_pet_id: petId, p_expected_version: target?.version ?? null,
      p_visit_at: values.visit_at, p_visit_type: draft.visit_type, p_location: draft.location,
      p_subjective: draft.subjective, p_objective: draft.objective, p_assessment: draft.assessment, p_plan: draft.plan,
    });
    if (error) {
      if (!target && !outcomeUnknown(error)) sentNote.current = null;
      throw error;
    }
    if (!data) throw new Error('No saved record was returned. Reload before retrying.');
    sentNote.current = null; adopt(data, true); setMessage('Draft saved.');
  });
  const sign = () => run(async () => {
    if (!record || dirty) throw new Error('Save and review your draft before signing.');
    const missing = missingToSign(record);
    if (missing) throw new Error(missing);
    const { data, error } = await supabase.rpc('sign_clinical_encounter', { p_id: record.id, p_expected_version: record.version });
    if (error) throw error;
    if (!data) throw new Error('No signed record was returned. Reload before retrying.');
    adopt(data, true); setMessage('Encounter signed. Corrections can be added as an addendum.');
  });
  const append = () => run(async () => {
    if (!record || !addendum.trim()) return;
    const content = addendum.trim();
    const saved = () => {
      sentAddendum.current = null; setAddendum(''); setMessage('Addendum saved.');
      void cache.invalidateQueries({ queryKey: ['clinical-addenda', record.id] });
      void patientRecordChanged(cache, petId);
    };
    if (sentAddendum.current) {
      const { data, error } = await supabase.from('clinical_addenda').select('*').eq('encounter_id', record.id).order('created_at');
      if (error) throw error;
      const found = findSaved(sentAddendum.current, data, session!.user.id);
      if (found?.content === content) return saved();
      sentAddendum.current = null;
      if (found) {
        void cache.invalidateQueries({ queryKey: ['clinical-addenda', record.id] });
        throw new Error('Your earlier addendum was already saved. Check it in the list before you save this one too.');
      }
    }
    sentAddendum.current = sendingNew({ encounter_id: record.id, content }, addenda.data ?? []);
    const { error } = await supabase.rpc('add_clinical_addendum', { p_encounter_id: record.id, p_content: content });
    if (error) {
      if (!outcomeUnknown(error)) sentAddendum.current = null;
      throw error;
    }
    saved();
  });
  const reload = () => run(async () => {
    if (!record || !window.confirm('Discard your local changes and load the latest saved encounter?')) return;
    const { data, error } = await supabase.from('clinical_encounters').select('*').eq('id', record.id).eq('pet_id', petId).single();
    if (error) throw error;
    adopt(data, data.version !== record.version); setAddendum(''); setMessage('Latest saved encounter loaded.');
  });
  // A link never discards open work: it opens the note, or says what is in the way.
  const followLink = () => {
    if ((!startNew && !recordId) || handledLink.current === linkKey || !encounters.data || encounters.isFetching) return;
    handledLink.current = linkKey;
    const explain = (text: string) => { setLinkNotice(text); focusTarget.current = 'notice'; };
    const row = recordId ? encounters.data.find(saved => saved.id === recordId) : null;
    if (row && row.id === record?.id) setLinkNotice('');
    else if (recordId && !row) explain('That visit note was not found on this patient.');
    else if (appointmentBusy || busy || dirty || addendum.trim() || serviceDirty || assistanceDirty || assistanceBusy) explain('You have unfinished work in the open visit note. Save it, then open the other note.');
    else if (startNew && disabled) explain('A new visit note cannot be started while this patient is inactive or other work on this chart is unsaved.');
    else if (startNew) startNote();
    else select(row ?? null);
    if (startNew) onNewStarted?.();
  };
  useEffect(followLink);
  useEffect(() => {
    const target = focusTarget.current ? { text: subjective, offer, notice }[focusTarget.current].current : null;
    focusTarget.current = null;
    target?.scrollIntoView({ block: 'center' });
    target?.focus({ preventScroll: true });
  }, [draft, offered, linkNotice]);
  const appointmentReady = !appointmentId || (confirmedAppointment?.appointment_id === appointmentId && confirmedAppointment.encounter_id === record?.id);
  const forDictation = appointmentMode === 'dictation';
  const beforeRecording = appointmentId && forDictation ? async () => {
    if (!session || !record || !confirmedAppointment || !appointmentReady) throw Error('Confirm this appointment before recording.');
    const latest = await prepareAppointmentDictation(session.user.id, petId, appointmentId, confirmedAppointment.version, record.id);
    if (latest.status !== 'draft' || latest.version !== record.version) throw Error('The clinical encounter changed. Reload the saved record and confirm the appointment again before recording.');
  } : undefined;
  return <section className="space-y-6" aria-label="Clinical records">
    {appointmentId && <AppointmentDictation key={`${appointmentMode}:${appointmentId}`} petId={petId} appointmentId={appointmentId} mode={appointmentMode} encounters={encounters.data ?? []} blocked={disabled || dirty || !!addendum.trim() || problemDirty || serviceDirty || assistanceDirty || assistanceBusy || busy} onBusyChange={setAppointmentBusy} onPrepared={(row, context) => {
      adopt(row, !encounters.data?.some(saved => saved.id === row.id && saved.version === row.version)); setAddendum(''); setError(''); setMessage(forDictation ? 'Appointment encounter opened. Confirm recording permission below.' : 'Appointment encounter opened.');
      setConfirmedAppointment({ ...context, encounter_id: row.id, encounter_status: row.status as 'draft' | 'signed' });
      void cache.invalidateQueries({ queryKey: ['encounter-appointment-plan', session?.user.id, petId, row.id] });
      requestAnimationFrame(() => {
        const target = forDictation ? recorderSection.current : encounterHeading.current;
        target?.scrollIntoView({ block: 'center', behavior: 'smooth' });
        target?.focus({ preventScroll: true });
      });
    }} />}
    <Card><CardHeader className="flex flex-row items-center justify-between gap-3"><CardTitle className="text-lg">Visit notes</CardTitle><Button disabled={disabled || appointmentBusy || busy || serviceDirty || assistanceBusy} onClick={startNote}>New visit note</Button></CardHeader><CardContent className="space-y-4">
      {disabled && <p className="text-sm text-muted-foreground">This patient is inactive. Existing drafts can be corrected; encounter history and signed-record addenda remain available.</p>}
      {encounters.isPending && <p role="status">Loading visit notes…</p>}
      {encounters.isError && <p role="alert" className="text-destructive">Could not load visit notes. <button className="underline" onClick={() => void encounters.refetch()}>Retry</button></p>}
      {encounters.data?.length === 0 && <p className="text-sm text-muted-foreground">No visit notes yet.</p>}
      {linkNotice && <p ref={notice} id={recordId ? recordAnchor(recordId) : undefined} tabIndex={-1} role="alert" className={cn(ANCHOR_OFFSET, 'rounded-md border p-3 text-sm focus:outline-none')}>{linkNotice}</p>}
      {offered && <div ref={offer} tabIndex={-1} role="group" aria-label="Today's draft" className="space-y-3 rounded-md border border-warning p-3 focus:outline-none">
        <p className="text-sm">There is already a draft from today: {dateTime(offered.visit_at)} · {offered.visit_type}.</p>
        <div className="flex flex-wrap gap-2"><Button disabled={appointmentBusy || busy || serviceDirty || assistanceBusy} onClick={() => openNote(offered)}>Continue today's draft</Button><Button variant="outline" disabled={disabled || appointmentBusy || busy || serviceDirty || assistanceBusy} onClick={() => openNote(null)}>Start a separate note</Button></div>
      </div>}
      <div className="flex flex-wrap gap-2">{encounters.data?.map(row => <Button key={row.id} variant={record?.id === row.id ? 'secondary' : 'outline'} disabled={appointmentBusy || busy || serviceDirty || assistanceBusy} onClick={() => select(row)}>{dateTime(row.visit_at)} · {row.visit_type} · {row.status}</Button>)}</div>
      {draft && <div id={record ? recordAnchor(record.id) : undefined} tabIndex={-1} className={cn(ANCHOR_OFFSET, 'space-y-4 border-t pt-4 focus:outline-none')}>
        <div className="flex flex-wrap items-center justify-between gap-2"><h3 ref={encounterHeading} tabIndex={-1} className="font-semibold">{signed ? 'Signed visit note' : record ? 'Draft visit note' : 'New visit note'}</h3></div>
        {signed && <p className="text-sm">Signed by {author(record.signed_by)} on {record.signed_at ? dateTime(record.signed_at) : 'unknown time'} (America/Denver). Original text is locked.</p>}
        <fieldset disabled={appointmentBusy || busy || assistanceDirty || (disabled && !record)} className="space-y-4"><legend className="sr-only">Encounter details</legend><div className="grid gap-4 md:grid-cols-2"><div className="space-y-2"><Label htmlFor="visit-date">Visit date and time (America/Denver)</Label><Input readOnly={signed} id="visit-date" type="datetime-local" value={draft.visit_at} onChange={event => setDraft({ ...draft, visit_at: event.target.value })} /></div><div className="space-y-2"><Label htmlFor="visit-type">Visit type</Label><select disabled={signed} id="visit-type" className="flex h-10 w-full rounded-md border border-input bg-background px-3 text-sm disabled:opacity-100" value={draft.visit_type} onChange={event => { const visit_type = event.target.value as typeof draft.visit_type; setDraft({ ...draft, visit_type, location: visit_type === 'clinic' ? practiceAddress : visit_type === 'teleconsult' ? 'Teleconsult' : '' }); }}><option value="clinic">Clinic</option><option value="housecall">Housecall</option><option value="teleconsult">Teleconsult</option></select></div></div>
          <div className="space-y-2"><Label htmlFor="visit-location">Visit location</Label><Input readOnly={signed || draft.visit_type === 'teleconsult'} id="visit-location" maxLength={1000} value={draft.location} onChange={event => setDraft({ ...draft, location: event.target.value })} /></div>
          {(['subjective', 'objective', 'assessment', 'plan'] as const).map(field => <div key={field} className="space-y-2"><Label htmlFor={`soap-${field}`} >{field.charAt(0).toUpperCase() + field.slice(1)}</Label><Textarea ref={field === 'subjective' ? subjective : undefined} readOnly={signed} id={`soap-${field}`} rows={5} maxLength={50000} value={draft[field]} onChange={event => setDraft({ ...draft, [field]: event.target.value })} /></div>)}
        </fieldset>
        {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
        <p role="status" className="text-sm text-muted-foreground">{busy ? 'Saving…' : dirty ? 'Unsaved changes' : message || (record ? 'Saved record' : 'Not saved yet')}</p>
        {!signed && <div className="flex flex-wrap gap-2"><Button disabled={appointmentBusy || busy || assistanceDirty || (disabled && !record) || (!!record && !dirty)} onClick={() => void save()}>Save draft</Button>{canSignNotes(hasRole) ? <Button variant="outline" disabled={appointmentBusy || busy || assistanceDirty || dirty || !record} onClick={() => { const missing = missingToSign(record!); if (missing) setError(missing); else setConfirmSign(true); }}>Review and sign</Button> : <p className="flex min-h-10 items-center text-sm">A veterinarian needs to sign this note</p>}<p className="w-full text-xs text-muted-foreground">Save explicitly. Clinical text is not automatically saved.</p></div>}
        {record && <Button size="sm" variant="outline" disabled={appointmentBusy || busy || assistanceDirty} onClick={() => void reload()}>Reload latest saved record</Button>}
        {record && !signed && <p className="text-sm text-muted-foreground">Created by {author(record.created_by)} · Last updated by {author(record.updated_by)} on {dateTime(record.updated_at)} (America/Denver).</p>}
        {signed && <div className="space-y-3"><h4 className="font-semibold">Addenda</h4>{addenda.isPending && <p role="status">Loading addenda…</p>}{addenda.isError && <p role="alert" className="text-destructive">Could not load addenda. <button className="underline" onClick={() => void addenda.refetch()}>Retry</button></p>}{addenda.data?.map(item => <article key={item.id} className="rounded-md border p-3"><p className="text-xs text-muted-foreground">{author(item.created_by)} · {dateTime(item.created_at)} (America/Denver)</p><p className="mt-2 whitespace-pre-wrap text-sm">{item.content}</p></article>)}<Label htmlFor="addendum">Append a correction or additional information</Label><Textarea id="addendum" value={addendum} maxLength={50000} disabled={appointmentBusy || busy || assistanceDirty} onChange={event => setAddendum(event.target.value)} /><Button disabled={appointmentBusy || busy || assistanceDirty || !addendum.trim()} onClick={() => void append()}>Save addendum</Button></div>}
        {record && <EncounterAppointmentPlan petId={petId} clientId={clientId} encounterId={record.id} showActions={!signed} blocked={!appointmentReady || disabled || unsaved || assistanceBusy} />}
        {record && <div className="border-t pt-4">
          <Button type="button" variant="ghost" className="h-auto min-h-11 w-full justify-between whitespace-normal px-2 text-left" aria-expanded={helpersShown} aria-controls="note-helpers" disabled={assistanceDirty || assistanceBusy} onClick={() => setHelpersOpen(!helpersShown)}><span><span className="block font-semibold">Dictation and note helpers</span><span className="block text-xs font-normal text-muted-foreground">{assistanceDirty || assistanceBusy ? 'Finish or discard the open helper work to edit the note.' : 'Record or paste dictation, use a template, or draft from a call.'}</span></span><ChevronDown className={cn('h-4 w-4 shrink-0', helpersShown && 'rotate-180')} aria-hidden="true" /></Button>
          {/* Hidden, never removed: recordings and recovery state live in these tools. */}
          <div id="note-helpers" className={cn('mt-4 space-y-4', !helpersShown && 'hidden')}>
            {record && forDictation && <div ref={recorderSection} tabIndex={-1} className="rounded-md focus:outline-none focus:ring-2 focus:ring-ring">{!appointmentReady && <p role="status" className="mb-3 text-sm">Confirm the appointment above to record into its linked encounter.</p>}<ClinicalDictationAudio encounter={record} beforeStart={beforeRecording} blocked={!appointmentReady || appointmentBusy || disabled || dirty || !!addendum.trim() || problemDirty || serviceDirty || busy || dictationDirty || dictationBusy || noteDirty || noteBusy || callDirty || callBusy} onDirtyChange={setAudioDirty} onBusyChange={setAudioBusy} /></div>}
            {record && <ClinicalNoteDrafts encounter={record} blocked={appointmentBusy || disabled || dirty || !!addendum.trim() || problemDirty || serviceDirty || busy || audioDirty || audioBusy || dictationDirty || dictationBusy || callDirty || callBusy} onDirtyChange={setNoteDirty} onBusyChange={setNoteBusy} />}
            {record && <PatientCallDrafts encounter={record} blocked={appointmentBusy || disabled || dirty || !!addendum.trim() || problemDirty || serviceDirty || busy || audioDirty || audioBusy || dictationDirty || dictationBusy || noteDirty || noteBusy} onDirtyChange={setCallDirty} onBusyChange={setCallBusy} onAccepted={adopt} />}
            {record && <ClinicalDictationReview encounter={record} blocked={appointmentBusy || disabled || dirty || !!addendum.trim() || problemDirty || serviceDirty || busy || audioDirty || audioBusy || noteDirty || noteBusy || callDirty || callBusy} onDirtyChange={setDictationDirty} onBusyChange={setDictationBusy} onAccepted={adopt} />}
          </div>
        </div>}
      </div>}
    </CardContent></Card>
    <Section360 id="problems"><PatientProblems petId={petId} disabled={disabled || appointmentBusy || callDirty || callBusy} onDirtyChange={setProblemDirty} /></Section360>
    <PerformedServices petId={petId} encounterId={record?.id ?? null} disabled={disabled || appointmentBusy || callDirty || callBusy} onDirtyChange={setServiceDirty} />
    <AlertDialog open={confirmSign} onOpenChange={setConfirmSign}><AlertDialogContent><AlertDialogHeader><AlertDialogTitle>Sign this clinical encounter?</AlertDialogTitle><AlertDialogDescription>The saved SOAP record will be locked and attributed to your account. Review the text before signing. Later corrections must be recorded as addenda.</AlertDialogDescription></AlertDialogHeader><AlertDialogFooter><AlertDialogCancel>Keep reviewing</AlertDialogCancel><AlertDialogAction onClick={() => void sign()}>Sign saved encounter</AlertDialogAction></AlertDialogFooter></AlertDialogContent></AlertDialog>
  </section>;
}
