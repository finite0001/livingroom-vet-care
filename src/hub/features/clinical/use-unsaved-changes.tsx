import { useEffect } from 'react';
import { useBlocker } from 'react-router-dom';
import { AlertDialog, AlertDialogContent, AlertDialogHeader, AlertDialogTitle, AlertDialogDescription, AlertDialogFooter, AlertDialogCancel, AlertDialogAction } from '@/components/ui/alert-dialog';

export function useUnsavedChanges(dirty: boolean, description = 'Unsaved changes in this patient record will be lost. Save them before leaving if you want to keep them.', guardSearch = false) {
  // Chart sections keep drafts mounted. Some tools select a different record by query string.
  const blocker = useBlocker(({ currentLocation, nextLocation }) => dirty && (currentLocation.pathname !== nextLocation.pathname
    || (guardSearch && currentLocation.search !== nextLocation.search)));
  useEffect(() => {
    if (!dirty) return;
    const beforeUnload = (event: BeforeUnloadEvent) => { event.preventDefault(); event.returnValue = ''; };
    window.addEventListener('beforeunload', beforeUnload);
    return () => window.removeEventListener('beforeunload', beforeUnload);
  }, [dirty]);
  return <AlertDialog open={blocker.state === 'blocked'}><AlertDialogContent><AlertDialogHeader><AlertDialogTitle>Leave with unsaved changes?</AlertDialogTitle><AlertDialogDescription>{description}</AlertDialogDescription></AlertDialogHeader><AlertDialogFooter><AlertDialogCancel onClick={() => blocker.state === 'blocked' && blocker.reset()}>Keep editing</AlertDialogCancel><AlertDialogAction onClick={() => blocker.state === 'blocked' && blocker.proceed()}>Discard and leave</AlertDialogAction></AlertDialogFooter></AlertDialogContent></AlertDialog>;
}
