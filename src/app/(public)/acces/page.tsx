import { getLocale } from '@/lib/locale';
import { t } from '@/lib/i18n';
import { AccessForm } from '@/components/AccessForm';

export const dynamic = 'force-dynamic';
export default async function Access({ searchParams }: { searchParams: Promise<{ lien?: string }> }) {
  const d = t(await getLocale()).access;
  const old = (await searchParams).lien === 'ancien';
  return (
    <div className="container narrow" style={{ padding: '32px 0 48px' }}>
      <div className="stack">
        <h1 className="display-l">{d.title}</h1>
        {old && <p role="status">{d.oldLink}</p>}
        <p>{d.intro}</p>
        <AccessForm d={d} />
      </div>
    </div>
  );
}
