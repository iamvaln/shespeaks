import { redirect } from 'next/navigation';
import { currentMember } from '@/lib/authz';
import { LoginForm } from './LoginForm';
export const dynamic = 'force-dynamic';
export const metadata = { title: 'Connexion' };
export default async function LoginPage() {
  if (await currentMember()) redirect('/admin'); // already signed in (the footer link brings the team here); a member without a role stays here
  return (
    <div className="login-wrap">
      <div className="login-card card card-lg stack">
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img src="/brand/shespeaks-logo-clair.svg" alt="SheSpeaks by Techies Connect'" height={52} style={{ height: 52 }} />
        <div>
          <p className="label-s">ESPACE COACH</p>
          <h1 className="display-l" style={{ fontSize: 32, marginTop: 8 }}>Connexion</h1>
        </div>
        <LoginForm />
      </div>
    </div>
  );
}
