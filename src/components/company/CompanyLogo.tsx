import React, { useState } from 'react';
import { Camera, Loader2 } from 'lucide-react';
import { supabase } from '../../lib/supabase';

export default function CompanyLogo({ companyId, url, onDone }: { companyId: string; url?: string | null; onDone: () => void }) {
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);

  const upload = async (file?: File) => {
    if (!file) return;
    setFailed(false);
    if (!['image/jpeg', 'image/png', 'image/webp'].includes(file.type) || file.size > 2 * 1024 * 1024) {
      setFailed(true);
      return;
    }
    setBusy(true);
    const path = companyId + '/logo-' + Date.now() + '.' + file.type.split('/')[1];
    const { error } = await supabase.storage.from('avatars').upload(path, file);
    if (!error) {
      const logo_url = supabase.storage.from('avatars').getPublicUrl(path).data.publicUrl;
      const saved = await supabase.from('companies').update({ logo_url }).eq('id', companyId);
      if (saved.error) setFailed(true);
      else onDone();
    } else setFailed(true);
    setBusy(false);
  };

  return (
    <div className="shrink-0 text-center">
      <label className="relative flex h-14 w-14 cursor-pointer items-center justify-center overflow-hidden rounded-xl border border-white/15 bg-white/5">
        {busy ? <Loader2 className="h-5 w-5 animate-spin text-gold" />
          : url ? <img src={url} alt="Company logo" className="h-full w-full object-cover" />
          : <Camera className="h-5 w-5 text-white/40" />}
        <input type="file" accept="image/png,image/jpeg,image/webp" className="sr-only" aria-label="Upload logo"
          disabled={busy} onChange={e => void upload(e.target.files?.[0])} />
      </label>
      {failed && <p className="mt-1 text-[10px] text-danger">Under 2 MB</p>}
    </div>
  );
}
