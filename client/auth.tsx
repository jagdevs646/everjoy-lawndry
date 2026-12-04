import { translate } from './i18n';
import { LanguagePicker } from './language-picker';
import { FormEvent, useEffect, useState } from 'react';
import { api, ApiError, Student, Hostel, OtpStart, SignedIn, User } from './api';
import { go, shrinkPhoto, toast, useFormAction, useLoad, useRoute, useScrollTop } from './lib';
import { builtInServer, canChangeServer, isApp, probeServer, selectedWorkspace, selectWorkspace, serverAddress, setServer } from './platform';
import { Brand, Button, ErrorNote, Field, Icon, Sheet } from './ui';

type Info = { campuses?: {id:number;name:string}[]; hostels: Hostel[]; max_kg_per_order: number; counter_hours: string; email_codes?: boolean; email_domain?: string };

/**
 * "Check your email": the 6-digit code the server sent to the student's university email.
 * Used after the password on a new phone/browser, when setting up an imported account, and to finish registration.
 */
export function OtpStep({ start, onDone, onBack }: { start: OtpStart; onDone: (r: SignedIn) => void; onBack: () => void }) {
  const [challenge, setChallenge] = useState(start);
  const [code, setCode] = useState('');
  const reset = start.purpose === 'RESET';
  const [pw, setPw] = useState({ next: '', again: '' });
  const [wait, setWait] = useState(30);
  const { busy, error, setError, submit } = useFormAction();
  const resend = useFormAction();
  useEffect(() => {
    if (wait <= 0) return;
    const t = window.setTimeout(() => setWait(w => w - 1), 1000);
    return () => window.clearTimeout(t);
  }, [wait]);
  const verify = async (e?: FormEvent) => {
    e?.preventDefault();
    if (reset && pw.next !== pw.again) { setError(translate("The two passwords do not match.")); return; }
    const r = await submit(() => api<SignedIn>('/auth/otp', { workspace: '', body: { challenge: challenge.challenge, code, ...(reset ? { newPassword: pw.next } : {}) } }));
    if (r) onDone(r);
  };
  const again = async () => {
    setError('');
    const r = await resend.submit(() => api<OtpStart>('/auth/otp/resend', { workspace: '', body: { challenge: challenge.challenge } }), translate("New code sent"));
    if (r) { setChallenge(r); setCode(''); setWait(30); }
  };
  const what = start.purpose === 'LOGIN' ? 'This is a new phone or browser for your account.' : start.purpose === 'CLAIM' ? 'Your account was added by the laundry office.'
    : start.purpose === 'RESET' ? 'To choose a new password, confirm it’s you.' : start.purpose === 'EMAIL' ? 'Confirm this is your email.' : 'One last step to register.';
  return (
    <form className="auth-card" onSubmit={verify} noValidate>
      <button type="button" className="auth-back" onClick={onBack}><Icon name="back" size={18} />{translate("Back")}</button>
      <h1>{translate("Check your email")}</h1>
      <p className="lede">{translate(what)}{" "}{translate("We sent a 6-digit code to")}{" "}<b>{challenge.email_hint}</b>.</p>
      <Field label={translate("Code from the email")} hint={translate("It works for 10 minutes. Check the spam folder too.")}>
        <input className="otp-input" value={code} onChange={e => { const v = e.target.value.replace(/\D/g, '').slice(0, 6); setCode(v); }}
          inputMode="numeric" autoComplete="one-time-code" autoFocus aria-label={translate("6-digit code")} />
      </Field>
      {reset && <div className="field-row">
        <Field label={translate("New password")} hint={translate("At least 6 characters")}><input type="password" value={pw.next} onChange={e => setPw({ ...pw, next: e.target.value })} autoComplete="new-password" /></Field>
        <Field label={translate("Repeat password")}><input type="password" value={pw.again} onChange={e => setPw({ ...pw, again: e.target.value })} autoComplete="new-password" /></Field>
      </div>}
      {(error || resend.error) && <ErrorNote error={error || resend.error} />}
      <Button tone="primary" size="lg" block busy={busy} disabled={code.length !== 6 || (reset && pw.next.length < 6)}>{reset ? translate("Save new password") : translate("Continue")}</Button>
      <Button type="button" tone="plain" block busy={resend.busy} disabled={wait > 0} onClick={again}>{wait > 0 ? translate("Send a new code in {value1} s", { value1: wait }) : translate("Send a new code")}</Button>
      <p className="auth-foot">{translate("Wrong email or no access to it? Ask at the laundry counter; staff can update your email.")}</p>
    </form>
  );
}

export function PublicApp({ onSignedIn }: { onSignedIn: (u: User) => void }) {
  const [page] = useRoute();
  useScrollTop(page || '');
  const accountSetup = page === 'register' || page === 'claim' || page === 'customer';
  const [loginOptions, setLoginOptions] = useState<Info['campuses']>();
  const [loginWorkspace, setLoginWorkspace] = useState('');
  const [campus, setCampus] = useState(selectedWorkspace);
  const [serverRev, setServerRev] = useState(0);   // bump to reload after the app's server address changes
  const info = useLoad(() => api<Info>('/public/info'), [serverRev,campus]);
  return (
    <div className="public">
      <header className="public-header">
        <Brand />
        <LanguagePicker />
      </header>
      <aside className={`public-art${accountSetup ? ' public-art-wide-only' : ''}`} aria-hidden="true">
        <div className="demo-tag-mount">
          <div className="demo-tag-hanger">
            <div className="demo-tag">
              <span className="demo-tag-hole" />
              <span className="demo-tag-no">EJ-1042</span>
              <span className="demo-tag-line">{translate("14 clothes · 4.2 kg")}</span>
              <div className="demo-tag-stub">
                <Icon name="qr" size={38} />
                <span>{translate("Checked in")}<strong>{translate("Mon, 10:15 AM")}</strong></span>
              </div>
            </div>
          </div>
        </div>
        <p className="public-pitch">{translate("Campus & counter services")}</p>
      </aside>
      <main className="public-main">
        {isApp && info.error && !info.data && <div className="server-problem"><ErrorNote error={info.error} retry={info.reload} /></div>}
        {(page === 'register' || page === 'claim') && (info.data?.campuses?.length ?? 0) > 1 &&
          <Field label={translate("Which university?")}><select value={campus || info.data?.campuses?.[0]?.id} onChange={e => { selectWorkspace(e.target.value); setCampus(e.target.value); }}>
            {info.data?.campuses?.map(w => <option key={w.id} value={w.id}>{w.name}</option>)}
          </select></Field>}
        {page === 'register'
          ? <Register key={campus} info={info.data} onSignedIn={onSignedIn} />
          : page === 'customer' ? <CustomerRegister onSignedIn={onSignedIn} />
          : page === 'claim' ? <Claim key={campus} onSignedIn={onSignedIn} />
          : <SignIn loginOptions={loginOptions} loginWorkspace={loginWorkspace} onSelectWorkspace={setLoginWorkspace} onChooseCampus={retail => {
              const options = [...(info.data?.campuses ?? []), ...(retail ? [retail] : [])];
              setLoginOptions(options);
              setLoginWorkspace(String(options[0]?.id ?? ''));
            }} onSignedIn={onSignedIn} counterHours={info.data?.counter_hours} />}
        {isApp && canChangeServer && <ServerLine onChanged={() => setServerRev(r => r + 1)} highlight={!!info.error && !info.data} />}
      </main>
    </div>
  );
}

function LoginLocation({ options, value, set }: { options?: Info['campuses']; value: string; set: (id:string)=>void }) {
  if (!options?.length) return null;
  return <Field label={translate("Which account location?")}><select value={value} onChange={e=>set(e.target.value)}>
    {options.map(w=><option key={w.id} value={w.id}>{w.name}</option>)}
  </select></Field>;
}

function SignIn({ onSignedIn, counterHours, onChooseCampus, loginOptions, loginWorkspace, onSelectWorkspace }: {
  onChooseCampus: (retail?: {id:number;name:string}) => void; loginOptions?: Info['campuses']; loginWorkspace: string; onSelectWorkspace: (id:string)=>void; onSignedIn: (u: User) => void; counterHours?: string }) {
  const [loginId, setLoginId] = useState('');
  const [password, setPassword] = useState('');
  const [otp, setOtp] = useState<OtpStart | null>(null);
  const [forgot, setForgot] = useState(false);
  const { busy, error, submit: send } = useFormAction();
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    const r = await send(() => api<SignedIn | OtpStart>('/auth/login', { body: { loginId, password }, workspace: loginWorkspace }).catch((e: ApiError) => { if (e.details?.code === 'CHOOSE_CAMPUS') onChooseCampus(e.details.retail); throw e; }));
    if (!r) return;
    if ('otp_required' in r) { setOtp(r); return; }
    onSignedIn(r.user);
  };
  if (otp) return <OtpStep start={otp} onDone={r => { if (otp.purpose === 'RESET') toast(translate("New password saved")); onSignedIn(r.user); }} onBack={() => { setOtp(null); setPassword(''); }} />;
  if (forgot) return <Forgot loginId={loginId} loginWorkspace={loginWorkspace} loginOptions={loginOptions} onSelectWorkspace={onSelectWorkspace} onChooseCampus={onChooseCampus} counterHours={counterHours} onCode={o => { setForgot(false); setOtp(o); }} onBack={() => setForgot(false)} />;
  return (
    <form className="auth-card" onSubmit={submit} noValidate>
      <h1>{translate("Sign in")}</h1>
      <p className="lede">{translate("Use your username, student ID or mobile number.")}</p>
      <LoginLocation options={loginOptions} value={loginWorkspace} set={onSelectWorkspace}/>
      <Field label={translate("Mobile, ID card no. or username")}>
        <input value={loginId} onChange={e => setLoginId(e.target.value)} autoComplete="username" autoCapitalize="characters" spellCheck={false} required />
      </Field>
      <Field label={translate("Password")}>
        <input type="password" value={password} onChange={e => setPassword(e.target.value)} autoComplete="current-password" required />
      </Field>
      <button type="button" className="link-btn login-recovery" onClick={() => setForgot(true)}>{translate("Forgot password?")}</button>
      {error && <ErrorNote error={error} />}
      <Button tone="primary" size="lg" block busy={busy} disabled={!loginId || !password}>{translate("Sign in")}</Button>
      <nav className="login-setup" aria-label={translate("Create or claim an account")}>
        <h2>{translate("Create or claim an account")}</h2>
        <a href="#/register"><Icon name="card" size={18} /><span>{translate("Register with your student ID")}</span><Icon name="next" size={16} /></a>
        <a href="#/claim"><Icon name="tag" size={18} /><span>{translate("Use a claim code")}</span><Icon name="next" size={16} /></a>
        <a href="#/customer"><Icon name="user" size={18} /><span>{translate("Create a customer account")}</span><Icon name="next" size={16} /></a>
      </nav>
      <div className="login-links">
        <a href="guide/students.html">{translate("Student guide")}</a>
        {!isApp && <a href="/download.html">{translate("Get the app")}</a>}
      </div>
    </form>
  );
}

/** Forgot password: a code goes to the student's university email, then they choose a new password. */
function Forgot({ loginId, counterHours, onCode, onBack, loginWorkspace, loginOptions, onSelectWorkspace, onChooseCampus }: { loginId: string; loginWorkspace:string; loginOptions?:Info['campuses']; onSelectWorkspace:(id:string)=>void; onChooseCampus:(retail?:{id:number;name:string})=>void; counterHours?: string; onCode: (o: OtpStart) => void; onBack: () => void }) {
  const [id, setId] = useState(loginId);
  const { busy, error, submit } = useFormAction();
  const send = async (e: FormEvent) => {
    e.preventDefault();
    const r = await submit(() => api<OtpStart>('/auth/forgot', { workspace:loginWorkspace, body: { loginId: id } }).catch((err:ApiError)=>{ if (err.details?.code === 'CHOOSE_CAMPUS') onChooseCampus(err.details.retail); throw err; }));
    if (r) onCode(r);
  };
  return (
    <form className="auth-card" onSubmit={send} noValidate>
      <button type="button" className="auth-back" onClick={onBack}><Icon name="back" size={18} />{translate("Sign in")}</button>
      <h1>{translate("Forgot password")}</h1>
      <p className="lede">{translate("Enter your customer mobile number or student ID. We’ll email a code to the address on your account.")}</p>
      <LoginLocation options={loginOptions} value={loginWorkspace} set={onSelectWorkspace}/>
      <Field label={translate("Mobile or ID card no.")}><input value={id} onChange={e => setId(e.target.value)} autoCapitalize="characters" spellCheck={false} autoFocus /></Field>
      {error && <ErrorNote error={error} />}
      <Button tone="primary" size="lg" block busy={busy} disabled={!id.trim()}>{translate("Email me a code")}</Button>
      <p className="auth-foot">{translate("No email on your account, or you are staff? Ask at the laundry counter")}{counterHours ? ` (${counterHours})` : ''}{translate(": staff or the admin can give you a temporary password.")}</p>
    </form>
  );
}

function CustomerRegister({ onSignedIn }: { onSignedIn: (user: User) => void }) {
  const [draft, setDraft] = useState({ name: '', mobile: '', email: '', address: '', password: '', repeat: '', claimCode: '' });
  const [claimRequired, setClaimRequired] = useState(false);
  const [otp, setOtp] = useState<OtpStart | null>(null);
  const { busy, error, setError, submit } = useFormAction();
  function field(key: keyof typeof draft, value: string) {
    setDraft(f => ({ ...f, [key]: value }));
    if (key === 'mobile') setClaimRequired(false);
  }
  async function save(e: FormEvent) {
    e.preventDefault();
    if (draft.password !== draft.repeat) { setError(translate("The two passwords do not match.")); return; }
    const {repeat, ...body} = draft;
    const result = await submit(() => api<SignedIn | OtpStart>('/auth/customer-signup', { body, workspace: '' }).catch((err: ApiError) => {
      if (err.details?.code === 'CUSTOMER_CLAIM_REQUIRED') setClaimRequired(true);
      throw err;
    }));
    if (!result) return;
    if ('otp_required' in result) setOtp(result);
    else onSignedIn(result.user);
  }
  if (otp) return <OtpStep start={otp} onDone={result => onSignedIn(result.user)} onBack={() => setOtp(null)} />;
  return <form className="auth-card" onSubmit={save}>
    <a className="auth-back" href="#/"><Icon name="back" size={18} />{translate("Sign in")}</a>
    <h1>{translate("Create a customer account")}</h1>
    <Field label={translate("Full name")}><input required maxLength={80} autoComplete="name" value={draft.name} onChange={e => field('name',e.target.value)} /></Field>
    <Field label={translate("Mobile number")} hint={translate("Use this number to sign in.")}><input required type="tel" inputMode="tel" autoComplete="tel" placeholder={translate("10-digit mobile number")} value={draft.mobile} onChange={e => field('mobile',e.target.value)} /></Field>
    <Field label={translate("Email")}><input required type="email" autoComplete="email" value={draft.email} onChange={e => field('email',e.target.value)} /></Field>
    <Field label={translate("Address")}><textarea required minLength={3} maxLength={300} autoComplete="street-address" value={draft.address} onChange={e => field('address',e.target.value)} /></Field>
    <div className="field-row">
      <Field label={translate("Password")} hint={translate("At least 6 characters")}><input required type="password" minLength={6} maxLength={100} autoComplete="new-password" value={draft.password} onChange={e => field('password',e.target.value)} /></Field>
      <Field label={translate("Repeat password")}><input required type="password" autoComplete="new-password" value={draft.repeat} onChange={e => field('repeat',e.target.value)} /></Field>
    </div>
    {claimRequired && <Field label={translate("Claim code from the counter")} hint={translate("Ask staff for the code that links your previous orders.")}><input required autoFocus autoComplete="one-time-code" value={draft.claimCode} onChange={e => field('claimCode',e.target.value)} /></Field>}
    {error && <ErrorNote error={error}/>}
    <Button tone="primary" size="lg" block busy={busy}>{translate("Create account")}</Button>
  </form>;
}

function Claim({ onSignedIn }: { onSignedIn: (user: User) => void }) {
  const [identifier, setIdentifier] = useState('');
  const [code, setCode] = useState('');
  const [ticket, setTicket] = useState('');
  const [password, setPassword] = useState('');
  const [repeat, setRepeat] = useState('');
  const { busy, submit, error, setError } = useFormAction();
  async function save(e: FormEvent) {
    e.preventDefault();
    if (!ticket) {
      const r = await submit(() => api<{ ticket: string }>('/auth/claim', { body: { identifier, code } }));
      if (r) { setTicket(r.ticket); setCode(''); }
    } else {
      if (password !== repeat) return setError(translate("The two passwords do not match."));
      const r = await submit(() => api<SignedIn>('/auth/claim/password', { body: { ticket, password } }));
      if (r) onSignedIn(r.user);
    }
  }
  return <form className="auth-card" onSubmit={save}>
    <a className="auth-back" href="#/"><Icon name="back" size={18} />{translate("Back to sign in")}</a>
    <h1>{ticket ? translate("Set your password") : translate("Have a claim code?")}</h1>
    {ticket ? <div className="field-row">
      <Field label={translate("Password")} hint={translate("At least 6 characters")}><input type="password" minLength={6} required autoComplete="new-password" value={password} onChange={e => setPassword(e.target.value)} /></Field>
      <Field label={translate("Repeat password")}><input type="password" required autoComplete="new-password" value={repeat} onChange={e => setRepeat(e.target.value)} /></Field>
    </div> : <>
      <Field label={translate("ID card no. or university email")}><input required autoComplete="username" value={identifier} onChange={e => setIdentifier(e.target.value)} /></Field>
      <Field label={translate("Claim code")}><input required placeholder="NZVE-6H4H" autoComplete="one-time-code" value={code} onChange={e => setCode(e.target.value.toUpperCase())} /></Field>
    </>}
    {error && <ErrorNote error={error} />}
    <Button tone="primary" size="lg" block busy={busy}>{ticket ? translate("Save password") : translate("Register")}</Button>
  </form>;
}

export function CompleteProfile({ onDone, onSignOut }: { onDone: () => void; onSignOut: () => void }) {
  const profile = useLoad(() => api<{ profile: Student }>('/auth/me'), []);
  const info = useLoad(() => api<Info>('/public/info'), []);
  const [mobile, setMobile] = useState('');
  const [email, setEmail] = useState('');
  const [photo, setPhoto] = useState<File | null>(null);
  const [otp, setOtp] = useState<OtpStart | null>(null);
  const { busy, error, submit } = useFormAction();
  const p = profile.data?.profile;
  const finish = () => submit(async () => {
    await api('/me/complete-profile', { body: { mobile } });
    onDone();
  });
  if (otp) return <OtpStep start={otp} onBack={() => setOtp(null)} onDone={() => { setOtp(null); void finish(); }} />;
  async function save(e: FormEvent) {
    e.preventDefault();
    if (!p || !info.data) return;
    await submit(async () => {
      if (!p.photo && photo) {
        const image = await shrinkPhoto(photo, 900);
        const form = new FormData();
        form.append('photo', image, image === photo ? photo.name : 'photo.jpg');
        await api('/me/photo', { form });
        await profile.reload();
      }
      if (info.data?.email_codes && !p.email) {
        setOtp(await api<OtpStart>('/me/email', { method: 'PUT', body: { email } }));
      } else {
        await api('/me/complete-profile', { body: { mobile } });
        onDone();
      }
    });
  }
  return <div className="forced-wrap"><form className="auth-card" onSubmit={save}>
    <h1>{translate("Complete your profile")}</h1>
    {p && !p.mobile && <Field label={translate("Mobile number")}><input required type="tel" pattern="[6-9][0-9]{9}" value={mobile} onChange={e => setMobile(e.target.value)} /></Field>}
    {p && !p.photo && <Field label={translate("Profile photo")}><input required type="file" accept="image/*" onChange={e => setPhoto(e.target.files?.[0] ?? null)} /></Field>}
    {p && info.data?.email_codes && !p.email && <Field label={translate("University email")}><input required type="email" value={email} onChange={e => setEmail(e.target.value)} /></Field>}
    {(error || profile.error || info.error) && <ErrorNote error={error || profile.error || info.error || ''} />}
    <Button tone="primary" busy={busy} disabled={!p || !info.data}>{translate("Continue")}</Button>
    <Button type="button" onClick={onSignOut}>{translate("Sign out")}</Button>
  </form></div>;
}

function Register({ info, onSignedIn }: { info?: Info; onSignedIn: (u: User) => void }) {
  const [f, setF] = useState({ idCardNo: '', name: '', mobile: '', email: '', hostelId: '', roomNo: '', password: '', confirm: '' });
  const [showClaim, setShowClaim] = useState(false);
  const [otp, setOtp] = useState<OtpStart | null>(null);
  const finish = (r: SignedIn) => { if (r.claimed) toast(translate("Your account is ready. The laundry office already checked your details.")); go(''); onSignedIn(r.user); };
  const { busy, error, setError, submit: send } = useFormAction();
  const set = (k: keyof typeof f) => (e: { target: { value: string } }) => setF({ ...f, [k]: e.target.value });
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (f.password !== f.confirm) return setError(translate("The two passwords do not match."));
    const r = await send(() => api<SignedIn | OtpStart>('/auth/signup', { body: { ...f, selfRegistration: true } }).catch((err: ApiError) => {
      if (err.details?.code === 'CLAIM_CODE') setShowClaim(true);
      throw err;
    }));
    if (!r) return;
    if ('otp_required' in r) { setOtp(r); return; }
    finish(r);
  };
  if (otp) return <OtpStep start={otp} onDone={finish} onBack={() => setOtp(null)} />;
  const noHostels = info && info.hostels.length === 0;
  return (
    <form className="auth-card" onSubmit={submit} noValidate>
      <a className="auth-back" href="#/"><Icon name="back" size={18} />{translate("Sign in")}</a>
      <h1>{translate("Register")}</h1>
      <p className="lede">{translate("Fill this once. Then show your ID card at the counter and staff will approve you.")}</p>
      {noHostels && <ErrorNote error={translate("Registration opens once the laundry office adds the hostel list. Please check back soon.")} />}
      <Field label={translate("ID card no.")} hint={translate("Exactly as printed on your university ID card")}>
        <input value={f.idCardNo} onChange={set('idCardNo')} autoCapitalize="characters" spellCheck={false} autoComplete="username" required />
      </Field>
      <Field label={translate("Full name")}>
        <input value={f.name} onChange={set('name')} autoComplete="name" autoCapitalize="words" required />
      </Field>
      <Field label={translate("Mobile number")}>
        <input value={f.mobile} onChange={set('mobile')} inputMode="tel" autoComplete="tel-national" placeholder={translate("10 digits")} required />
      </Field>
      <Field label={info?.email_codes ? translate("University email") : translate("University email (optional)")} hint={translate("A code is sent here to confirm it's you{value1}.", { value1: info?.email_domain ? `. Must end with @${info.email_domain.replace(/^@/, '')}` : '' })}>
        <input type="email" value={f.email} onChange={set('email')} inputMode="email" autoComplete="email" autoCapitalize="none" spellCheck={false}
          placeholder={info?.email_domain ? translate("name@{value1}", { value1: info.email_domain.replace(/^@/, '') }) : translate("name@university.edu")} />
      </Field>
      <div className="field-row">
        <Field label={translate("Hostel")}>
          <select value={f.hostelId} onChange={set('hostelId')} required>
            <option value="">{translate("Choose")}</option>
            {info?.hostels.map(h => <option key={h.id} value={h.id}>{h.name}</option>)}
          </select>
        </Field>
        <Field label={translate("Room no.")}>
          <input value={f.roomNo} onChange={set('roomNo')} autoCapitalize="characters" required />
        </Field>
      </div>
      {showClaim && <a href="#/claim">{translate("Have a claim code?")}</a>}
      <div className="field-row">
        <Field label={translate("Password")} hint={translate("At least 6 characters")}>
          <input type="password" value={f.password} onChange={set('password')} autoComplete="new-password" required />
        </Field>
        <Field label={translate("Repeat password")}>
          <input type="password" value={f.confirm} onChange={set('confirm')} autoComplete="new-password" required />
        </Field>
      </div>
      {error && <ErrorNote error={error} />}
      <Button tone="primary" size="lg" block busy={busy} disabled={!!noHostels}>{translate("Register")}</Button>
    </form>
  );
}

/** App only: which Everjoy server this phone talks to, with a way to change it (e.g. laptop for testing → real domain). */
function ServerLine({ onChanged, highlight }: { onChanged: () => void; highlight: boolean }) {
  const [open, setOpen] = useState(false);
  const host = serverAddress().replace(/^https?:\/\//, '') || 'not set';
  return (
    <>
      <p className={`server-line${highlight ? ' bad' : ''}`}>
        <Icon name="database" size={16} />
        <span>{translate("Laundry server:")}{" "}<b>{host}</b></span>
        <button type="button" className="link-btn" onClick={() => setOpen(true)}>{translate("Change")}</button>
      </p>
      {open && <Sheet title={translate("Laundry server")} onClose={() => setOpen(false)} size="sm"><ServerForm onSaved={() => { setOpen(false); onChanged(); }} /></Sheet>}
    </>
  );
}

function ServerForm({ onSaved }: { onSaved: () => void }) {
  const [url, setUrl] = useState(serverAddress());
  const { busy, error, submit } = useFormAction();
  const save = async (value = url) => {
    const ok = await submit(async () => { const base = await probeServer(value); await setServer(base); return base; });
    if (ok) { toast(translate("Connected to {value1}", { value1: ok.replace(/^https?:\/\//, '') })); onSaved(); }
  };
  return (
    <form className="stack" onSubmit={e => { e.preventDefault(); void save(); }}>
      <p className="muted">{translate("Ask the laundry office for this address. Changing it signs you out on this phone.")}</p>
      <Field label={translate("Server address")} hint={translate("For example laundry.youruniversity.edu")}>
        <input value={url} onChange={e => setUrl(e.target.value)} inputMode="url" autoCapitalize="none" autoCorrect="off" spellCheck={false} />
      </Field>
      {error && <ErrorNote error={error} />}
      <Button tone="primary" block busy={busy}>{translate("Test and save")}</Button>
      {builtInServer() && builtInServer() !== serverAddress() && <Button type="button" tone="plain" block onClick={() => { setUrl(builtInServer()); void save(builtInServer()); }}>{translate("Use the original address")}</Button>}
    </form>
  );
}

export function ChangePassword({ user, onDone, forced, onSignOut }: { user: User; onDone: (u: User) => void; forced?: boolean; onSignOut?: () => void }) {
  const [f, setF] = useState({ current: '', next: '', confirm: '' });
  const { busy, error, setError, submit: send } = useFormAction();
  const min = user.role === 'STUDENT' ? 6 : 8;
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (f.next !== f.confirm) return setError(translate("The new passwords do not match."));
    const r = await send(() => api<{ user: User }>('/auth/password', { body: { current: f.current, next: f.next } }), 'Password changed');
    if (r) onDone(r.user);
  };
  return (
    <form className={forced ? 'auth-card forced' : 'stack'} onSubmit={submit} noValidate>
      {forced && <>
        <Brand />
        <h1>{translate("Set your own password")}</h1>
        <p className="lede">{translate("You signed in with a temporary password. Choose a new one to continue.")}</p>
      </>}
      <Field label={forced ? translate("Temporary password") : translate("Current password")}>
        <input type="password" value={f.current} onChange={e => setF({ ...f, current: e.target.value })} autoComplete="current-password" required />
      </Field>
      <Field label={translate("New password")} hint={translate("At least {value1} characters", { value1: min })}>
        <input type="password" value={f.next} onChange={e => setF({ ...f, next: e.target.value })} autoComplete="new-password" required />
      </Field>
      <Field label={translate("Repeat new password")}>
        <input type="password" value={f.confirm} onChange={e => setF({ ...f, confirm: e.target.value })} autoComplete="new-password" required />
      </Field>
      {error && <ErrorNote error={error} />}
      <Button tone="primary" size={forced ? 'lg' : 'md'} block={forced} busy={busy}>{translate("Save new password")}</Button>
      {forced && onSignOut && <button type="button" className="link-btn" onClick={onSignOut}>{translate("Sign out")}</button>}
    </form>
  );
}
