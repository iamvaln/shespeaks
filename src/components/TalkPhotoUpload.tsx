'use client';
// Upload of a talk's portrait (one file) or stage photos (several), to /api/admin/talks/<id>/photos, then the fiche refreshes.
import { PhotoUpload } from './PhotoUpload';

export function TalkPhotoUpload({ talkId, portrait, label }: { talkId: number; portrait: boolean; label: string }) {
  return <PhotoUpload url={`/api/admin/talks/${talkId}/photos`} fields={{ portrait: portrait ? '1' : '0' }} multiple={!portrait} label={label} />;
}
