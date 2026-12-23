#!/usr/bin/env bash
# Re-runs the jobs of a CI run on main that GitHub never assigned a runner to,
# then opens an issue if they still can't get one.
# Called by .github/workflows/retry-unacquired-jobs.yml.
set -euo pipefail

: "${REPO:?}" "${RUN_ID:?}" "${HEAD_SHA:?}"
MAX_RETRIES="${MAX_RETRIES:-5}"
RETRY_DELAY="${RETRY_DELAY:-900}"     # seconds to wait before each re-run
POLL_INTERVAL="${POLL_INTERVAL:-60}"  # seconds between status checks

RUN_URL="https://github.com/$REPO/actions/runs/$RUN_ID"
ISSUE_TITLE="Release blocked: CI on main could not get a runner"

# Prints "<kind><TAB><job name>" for each job that did not pass. Kinds:
#   unacquired  no runner was ever assigned
#   failed      the job ran and failed
#   cancelled   cancelled for another reason, e.g. by a newer push
# A job cancelled by a newer push can lack a runner too, so only the
# annotation tells the two apart.
classify_jobs() {
  local jobs id conclusion name messages
  jobs=$(gh api "repos/$REPO/actions/runs/$RUN_ID/jobs?filter=latest&per_page=100" \
    --jq '.jobs[] | select(.conclusion != "success" and .conclusion != "skipped") | [.id, .conclusion, .name] | @tsv')
  [[ -n "$jobs" ]] || return 0
  while IFS=$'\t' read -r id conclusion name; do
    messages=$(gh api "repos/$REPO/check-runs/$id/annotations" --jq '.[].message')
    if [[ "$messages" == *"was not acquired by Runner"* ]]; then
      printf 'unacquired\t%s\n' "$name"
    elif [[ "$conclusion" == cancelled ]]; then
      printf 'cancelled\t%s\n' "$name"
    else
      printf 'failed\t%s\n' "$name"
    fi
  done <<< "$jobs"
}

names_of() { awk -F'\t' -v kind="$1" '$1 == kind { print "- " $2 }' <<< "$2"; }

open_issue() {
  local reason="$1" jobs="$2" existing body
  body="$reason

Jobs that never got a runner:
$jobs

The release for $HEAD_SHA has not been published. To try again, choose **Re-run failed jobs** on [the CI run]($RUN_URL)."
  existing=$(gh api "repos/$REPO/issues?state=open&per_page=100" |
    jq -r --arg title "$ISSUE_TITLE" 'map(select(.title == $title and .pull_request == null)) | .[0].number // empty')
  if [[ -n "$existing" ]]; then
    gh api "repos/$REPO/issues/$existing/comments" -f body="$body" --silent
    echo "Commented on issue #$existing."
  else
    gh api "repos/$REPO/issues" -f title="$ISSUE_TITLE" -f body="$body" --silent
    echo "Opened an issue."
  fi
}

# Waits for the given attempt to finish. Tolerates API errors while polling.
wait_for_attempt() {
  local attempt="$1" state
  while true; do
    sleep "$POLL_INTERVAL"
    state=$(gh api "repos/$REPO/actions/runs/$RUN_ID" --jq '"\(.run_attempt) \(.status)"') || continue
    [[ "$state" == "$attempt completed" ]] && return 0
  done
}

retries=0
while true; do
  jobs=$(classify_jobs)
  echo "Jobs that did not pass: ${jobs:-none}"
  unacquired=$(names_of unacquired "$jobs")
  failed=$(names_of failed "$jobs")

  if [[ -z "$unacquired" ]]; then
    echo "No job is waiting for a runner, nothing to retry."
    exit 0
  fi
  # A newer push has its own CI run and release. Re-running this one could
  # cancel it, because both share a concurrency group.
  if [[ "$(gh api "repos/$REPO/commits/main" --jq .sha)" != "$HEAD_SHA" ]]; then
    echo "main has moved on, leaving this run alone."
    exit 0
  fi
  if [[ -n "$failed" ]]; then
    open_issue "Some jobs never got a runner, and others failed, so CI was not retried. Failed jobs:
$failed" "$unacquired"
    exit 0
  fi
  if (( retries >= MAX_RETRIES )); then
    open_issue "GitHub had no runner for these jobs after $MAX_RETRIES automatic re-runs." "$unacquired"
    exit 0
  fi

  sleep "$RETRY_DELAY"
  # The wait is long enough for a new push or a manual re-run, so check again.
  if [[ "$(gh api "repos/$REPO/commits/main" --jq .sha)" != "$HEAD_SHA" ]]; then
    echo "main has moved on, leaving this run alone."
    exit 0
  fi
  read -r attempt status < <(gh api "repos/$REPO/actions/runs/$RUN_ID" --jq '"\(.run_attempt) \(.status)"')
  if [[ "$status" == completed ]]; then
    retries=$((retries + 1))
    echo "Re-run $retries of $MAX_RETRIES."
    gh api -X POST "repos/$REPO/actions/runs/$RUN_ID/rerun-failed-jobs" --silent
    attempt=$((attempt + 1))
  fi
  wait_for_attempt "$attempt"
done
