"""Per-site serialized queue with a minimum delay between requests."""
from __future__ import annotations

import asyncio
import time

from .errors import Cancelled, GatewayError, QueueFull


class Job:
    def __init__(self, prompt: str):
        self.prompt = prompt
        self.out: asyncio.Queue = asyncio.Queue()   # ("delta", str) | ("done", None) | ("error", Exception)
        self.cancel = asyncio.Event()


class SiteRunner:
    def __init__(self, adapter, min_delay_s: float, max_queue: int, clock=time.monotonic):
        self.adapter = adapter
        self.min_delay_s = min_delay_s
        self.max_queue = max_queue
        self.queue: asyncio.Queue[Job] = asyncio.Queue()
        self.busy = False
        self.last_end: float | None = None
        self._clock = clock
        self._task: asyncio.Task | None = None

    @property
    def depth(self) -> int:
        return self.queue.qsize() + (1 if self.busy else 0)

    def start(self):
        if self._task is None:
            self._task = asyncio.create_task(self._loop(), name=f"runner-{self.adapter.name}")

    async def stop(self):
        if self._task:
            self._task.cancel()
            try:
                await self._task
            except (asyncio.CancelledError, Exception):
                pass
            self._task = None

    def submit(self, prompt: str) -> Job:
        if self.depth >= self.max_queue:
            raise QueueFull(f"{self.adapter.name}: queue full ({self.max_queue}); slow down.", self.adapter.name)
        job = Job(prompt)
        self.queue.put_nowait(job)
        return job

    async def _wait_min_delay(self, job: Job):
        if self.last_end is None:
            return
        remaining = self.last_end + self.min_delay_s - self._clock()
        if remaining > 0:
            try:
                await asyncio.wait_for(job.cancel.wait(), timeout=remaining)
            except asyncio.TimeoutError:
                pass

    async def _loop(self):
        while True:
            job = await self.queue.get()
            self.busy = True
            try:
                if job.cancel.is_set():
                    continue
                await self._wait_min_delay(job)
                if job.cancel.is_set():
                    continue
                try:
                    async for delta in self.adapter.complete(job.prompt, job.cancel):
                        job.out.put_nowait(("delta", delta))
                    job.out.put_nowait(("done", None))
                except Cancelled:
                    job.out.put_nowait(("error", Cancelled("cancelled", self.adapter.name)))
                except GatewayError as e:
                    job.out.put_nowait(("error", e))
                except Exception as e:  # defensive: never kill the worker
                    from .errors import AdapterError
                    job.out.put_nowait(("error", AdapterError(f"unexpected: {type(e).__name__}", self.adapter.name)))
            finally:
                self.busy = False
                self.last_end = self._clock()
