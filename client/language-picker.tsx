import { useState } from 'react';
import { languages, setLanguage, translate, useLanguage } from './i18n';

export function LanguagePicker() {
  const current = useLanguage();
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  async function change(value: string) {
    setBusy(true);
    setFailed(false);
    try { await setLanguage(value); }
    catch { setFailed(true); }
    finally { setBusy(false); }
  }

  return <div>
    <label className="language-picker">
      <span>{translate('Language')}</span>
      <select value={current} disabled={busy} onChange={event => void change(event.target.value)}>
        {Object.entries(languages).map(([code, choice]) => <option key={code} value={code} lang={code} dir={choice.direction}>
          {choice.name}
        </option>)}
      </select>
    </label>
    {failed && <p role="alert" className="small">{translate('Could not load the selected language. Please try again.')}</p>}
  </div>;
}
