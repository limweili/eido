# Security

Report a security problem in private through the
[GitHub report form](https://github.com/limweili/eido/security/advisories/new).
If the form does not work, open an issue that asks for a private contact. Leave
the details of the problem out of that issue.

Include the Eido version, your operating system and the steps that show the
problem. Use made-up data. Never send real Boards, Profiles or keys.

Fixes go into the newest release. Older releases get no separate fixes.

## What Eido protects

Boards are in a file on your computer that Eido does not encrypt. Anyone who can
read your files can read them. OpenRouter and Linkup keys are outside that file,
encrypted by your operating system, and never in an export.

Eido goes online only for the [reasons in the README](README.md#what-goes-online).
A local AI tool can read and change files in the folders that you add to a Board,
and it can send them to its provider.

From version 1.0, Eido installs an update only after you agree and only when the
signature of the update list and the hash of the download are right. The Windows
installer has no signature from Windows' own system, so download it only from
[eido.so](https://eido.so/#download). The [privacy page](https://eido.so/privacy)
lists what each service receives.

If a key was exposed, revoke it at its provider.
