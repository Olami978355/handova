import { useEffect, useState } from 'react';
import { supabase } from '../../lib/supabase';

export function EvidenceTile({ stored }: { stored: string }) {
  const [url, setUrl] = useState('');
  const path = stored.split('/disputes/').pop() ?? '';

  useEffect(() => {
    let active = true;
    setUrl('');
    supabase.storage.from('disputes').createSignedUrl(path, 300).then(({ data }) => {
      if (active && data) setUrl(data.signedUrl);
    });
    return () => { active = false; };
  }, [path]);

  return (
    <a href={url || undefined} target="_blank" rel="noreferrer"
      className="aspect-square bg-white/5 rounded-xl overflow-hidden border border-white/8 flex items-center justify-center text-xs">
      {!url ? 'Unavailable' : path.toLowerCase().endsWith('.pdf') ? 'PDF' :
        <img src={url} alt="Evidence" className="w-full h-full object-cover" />}
    </a>
  );
}
