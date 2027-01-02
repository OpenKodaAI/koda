import { describe, expect, it } from 'vitest';
import { callFacts, policyContext } from '../testing';
import { evaluate } from '../decide/steps';

/** Full access on Windows (L09 §5.7.4): a line that hides what it runs still asks. */

const verdict = (line: string) => {
  const call = callFacts({
    toolName: 'shell',
    classes: ['execute'],
    command: { line, target: 'win32' },
  });
  const ctx = policyContext({ mode: 'full-access' });
  return evaluate(call, ctx, { agentId: null, dynamicClasses: true });
};

const HIDES = {
  'a shell or an interpreter that reads its program from a pipe': [
    'printf "touch no" | sh',
    'echo x://a;sh;:@',
    'echo a |sh|cat',
    'gc x|&bash',
    'Get-Content x.ps1 | powershell -',
    'gc x.ps1 | powershell -ExecutionPolicy Bypass -NoProfile',
    'gc x.ps1 | powershell -Version 2',
    'echo x | pwsh -Command -',
    'type x.cmd | cmd',
    'gc a | python',
    'gc a | node -',
    'gc a | wsl',
    'gc a | wsl -d Ubuntu',
    'gc a | wsl -- bash',
    'gc a | C:\\Git\\bin\\BASH.EXE',
    'cmd /c "echo a | sh"',
    'sh',
    'powershell',
  ],
  'encoded text, whose option PowerShell takes shortened': [
    'powershell -encod ZQBj',
    'pwsh -en ZQBj',
    'cd x; powershell -ec ZQBj',
    'cd x; powershell \u2013e ZQBj',
    'powershell -EncodedCommand:ZQBj',
    'pwsh /enc ZQBj',
  ],
  'a name that the shell puts together': [
    'ie`x $x',
    'cd x; r`m -r C:\\',
    'cd x; r"m" -r C:\\',
    'cd x && cmd /c "r^d /s /q C:\\x"',
    'cd x; bash -lc "r\\m -rf ~"',
  ],
  'something that stands in a variable, or a method': [
    'bash -c "$X"; echo a',
    'cd x; pwsh -Command $x',
    'icm -ScriptBlock $s',
    'Start-Process $x; echo a',
    '(Get-Item C:\\x).Delete($true)',
    'ls | % { $_.Delete() }',
    'ls | ForEach-Object Delete',
    'ls | % -MemberName "Delete"',
  ],
  'a shell beside this one, or the rights of an administrator': [
    'Start-Process powershell -Verb RunAs; echo a',
    'Start-Process setup.exe -Verb RunAs',
    'start cmd; echo a',
    'runas /user:a cmd; echo a',
    'gsudo; echo a',
  ],
};
const TELLS = [
  'Get-ChildItem -Recurse *.ts | Measure-Object',
  'if (Test-Path a) { Get-Content a }',
  'foreach ($f in "a","b") { node "$f.js" }',
  'echo "x" > a.txt',
  '$x = Get-Content a | ConvertFrom-Json; $x.name',
  'Get-Content a.json | python -c "import json"',
  'node -e "x"; echo a',
  'python --version; node -v',
  'powershell -File build.ps1; echo a',
  'powershell -ExecutionPolicy Bypass -File build.ps1',
  'bash build.sh; echo a',
  'sh -c "make lint"',
  'cmd /c dir',
  'wsl ls; echo a',
  'cat a | Select-String "sh"',
  'git commit -m "a; sh"',
];

describe('L09 AC 84, on Windows: a line that hides what it runs asks in Full access', () => {
  for (const [what, lines] of Object.entries(HIDES))
    it(what, () => {
      for (const line of lines) expect(verdict(line).reasons, line).toContain('dangerous_command');
    });

  it('and a line that says it does not', () => {
    for (const line of TELLS) expect(verdict(line).reasons, line).toEqual(['mode_full-access']);
  });
});
