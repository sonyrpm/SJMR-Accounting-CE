// Community Edition: there is no licence to activate. The About panel shows the edition and its licence instead.
import { useEffect } from "react";

export function LicenseActivateDialog(_props: { open: boolean; onClose: () => void; onSaved?: () => void }) {
  return null;
}

/** The first-run licence step never stops the Community Edition: it goes straight on to sign-in. */
export function FirstRunLicence({ onSignIn }: { booksExist: boolean; onSignIn: () => void }) {
  useEffect(() => {
    onSignIn();
  }, [onSignIn]);
  return null;
}

const SOURCE = "https://github.com/sonyrpm/SJMR-Accounting-CE";

export function LicenceAbout() {
  return (
    <div className="space-y-1 text-sm">
      <p className="font-semibold">SJMR Accounting Community Edition</p>
      <p className="text-muted">
        Copyright © 2026 <a className="text-primary underline" href="https://github.com/sonyrpm" target="_blank" rel="noreferrer">sonyrpm</a>. Free software under the GNU General Public License, version 3 only: you may share and change it. It comes without any
        warranty. <a className="text-primary underline" href={`${SOURCE}/blob/main/LICENSE`} target="_blank" rel="noreferrer">Licence</a> · <a className="text-primary underline" href={SOURCE} target="_blank" rel="noreferrer">Source code</a>
      </p>
      <p className="text-muted">No activation needed. Office LAN for up to 5 client PCs or phones, and up to 5 companies.</p>
      <p className="text-muted">
        The anonymous install count (a random install number, the version and the word &ldquo;free&rdquo;, about once a week) and the free registration
        are optional. Both are off until you choose them. See Settings › PC & backup › This installation.
      </p>
    </div>
  );
}
