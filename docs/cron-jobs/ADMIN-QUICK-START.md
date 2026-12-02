# Job Queue Quick Start

Open **Admin Tools → Job Queue** to run syncs, set up recurring jobs, and review background work.

## Run a job now

- Use **Quick Sync Actions** to queue a full sync, incremental sync, or totals sweep. The full sync queues both incremental sync and a totals sweep.
- Use **Create Job** for other job types. Leave **Run At** empty to make the job eligible immediately, or select a time for it to become eligible.
- Use **Run Worker Now** to process jobs that are already due. If the switch says **Job Queue Off**, turn it on first.

## Schedule a recurring job

In **Create Job**, turn on **Recurring Job** and choose how often and how long the job should run. After a successful run, the worker returns the job to the queue at its next interval.

Vercel Cron checks the production queue every five minutes. A job's own schedule determines when it becomes eligible for the worker to claim it.

## Monitor and troubleshoot

- Open **Job health** to check recent worker runs, pending and failed jobs, and Game Platform sync status.
- Check that the switch says **Job Queue On** if due jobs stay pending. Open the job details to inspect an error before choosing **Retry now** or **Cancel**.
- Turn the job queue switch off to pause new claims by scheduled and manual workers. The pause takes effect on the next worker cycle. After maintenance, turn the queue back on and check **Job health** for a recent worker run.
