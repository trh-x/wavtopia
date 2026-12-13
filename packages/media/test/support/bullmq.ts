/**
 * In-memory stand-in for BullMQ, so that importing the queue modules doesn't
 * connect to Redis or start workers. Queues record the jobs added to them.
 */
type JobState = "waiting" | "active" | "delayed" | "completed" | "failed";

export class FakeJob<T = any> {
  state: JobState = "waiting";
  attemptsMade = 0;
  progress = 0;
  returnvalue: unknown = undefined;

  constructor(
    public queue: FakeQueue<T>,
    public id: string,
    public name: string,
    public data: T,
    public opts: Record<string, any> = {}
  ) {}

  async getState() {
    return this.state;
  }
}

const allQueues: FakeQueue[] = [];
let nextJobId = 1;

export class FakeQueue<T = any> {
  jobs: FakeJob<T>[] = [];
  opts = { connection: {} };

  constructor(
    public name: string,
    public queueOptions: Record<string, any> = {}
  ) {
    allQueues.push(this);
  }

  async add(name: string, data: T, opts: Record<string, any> = {}) {
    const id = opts.jobId ?? String(nextJobId++);
    const existing = this.jobs.find((job) => job.id === id);
    if (existing) {
      // Like BullMQ, a job with an existing ID isn't added again
      return existing;
    }
    const job = new FakeJob(this, id, name, data, opts);
    if (opts.delay) job.state = "delayed";
    this.jobs.push(job);
    return job;
  }

  async getJob(id: string) {
    return this.jobs.find((job) => job.id === id);
  }

  async getJobs(states: JobState[] = []) {
    return this.jobs.filter(
      (job) => states.length === 0 || states.includes(job.state)
    );
  }

  async close() {}
}

export class FakeWorker {
  constructor(public name: string, public processor: unknown) {}
  on() {
    return this;
  }
  async close() {}
}

export class FakeQueueEvents {
  on() {
    return this;
  }
  async close() {}
}

export function resetQueues() {
  for (const queue of allQueues) {
    queue.jobs = [];
  }
}

export function createJob<T>(data: T, overrides: Partial<FakeJob<T>> = {}) {
  const queue = new FakeQueue<T>("test");
  return Object.assign(new FakeJob(queue, "job-1", "test", data, { attempts: 3 }), overrides);
}

export const bullmqMock = {
  Queue: FakeQueue,
  Worker: FakeWorker,
  QueueEvents: FakeQueueEvents,
};
