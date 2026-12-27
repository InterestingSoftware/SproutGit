export type PowershellLaunch = {
  /** Arguments for the `pwsh` executable. */
  args: string[];
  /** Extra environment variables `pwsh` must be started with. */
  env: Record<string, string>;
};

const CHECK_FUNCTION = 'function global:__sg { [CmdletBinding()] param() '
  + 'if (-not $global:?) { '
  + 'if (-not $global:SgFailed) { $global:SgFailed = if ($global:LASTEXITCODE) { $global:LASTEXITCODE } else { 1 } }; '
  // Leaves `$?` false, without showing an error, for scripts that check it themselves.
  + "$ErrorActionPreference = 'Ignore'; $PSCmdlet.WriteError([Management.Automation.ErrorRecord]::new([Exception]::new('failed'), 'SgFailed', 0, $null)) } }";

const ADD_CHECKS = '$__sg_block = $__sg.Ast.EndBlock; if ($__sg_block.Unnamed) { '
  + '$__sg_text = $__sg.ToString() + "`n__sg"; '
  + '$__sg_block.Statements | Select-Object -Skip 1 | Sort-Object { $_.Extent.StartOffset } -Descending '
  + "| ForEach-Object { $__sg_text = $__sg_text.Insert($_.Extent.StartOffset, '__sg;') }; "
  + '$__sg = [scriptblock]::Create($__sg_text) }';

/**
 * Starts PowerShell with a hook script on macOS and Linux, instead of typing
 * the script into it.
 *
 * Typing hangs there. While PowerShell starts, or runs another program, the
 * terminal turns each typed Enter (CR) into LF. PowerShell doesn't take LF as
 * Enter, so it joins the lines, never runs them and never reaches `exit`.
 *
 * The script runs in the global scope, so a keep-open terminal still has its
 * variables afterwards.
 *
 * Otherwise, PowerShell exits with a non-zero code if any of the script's
 * commands failed, not only the last one. PowerShell has no ERR trap, so a call
 * to `__sg` before each top-level statement checks `$?` of the previous one. It
 * goes on the same line to keep the line numbers in error messages. Inside a
 * block, only the last command's result is visible.
 */
export function buildPowershellLaunch(script: string, keepOpen: boolean): PowershellLaunch {
  const command = [
    '$__sg = $env:SPROUTGIT_HOOK_SCRIPT; Remove-Item Env:SPROUTGIT_HOOK_SCRIPT',
    // Show what is about to run, as if it had been typed.
    'Write-Host $__sg',
    `try { $__sg = [scriptblock]::Create($__sg) } catch { Write-Host $_ -ForegroundColor Red; ${keepOpen ? '$__sg = {}' : 'exit 1'} }`,
    // Nothing reads a keep-open hook's exit code, so leave its script untouched.
    ...(keepOpen ? [] : [CHECK_FUNCTION, ADD_CHECKS, '$global:SgFailed = 0; $global:LASTEXITCODE = 0']),
    '. $__sg',
    ...(keepOpen ? [] : ['exit $global:SgFailed']),
  ].join('; ');
  return {
    args: [...(keepOpen ? ['-NoExit'] : []), '-Command', command],
    env: { SPROUTGIT_HOOK_SCRIPT: script },
  };
}
