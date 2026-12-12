import { createSearchRequestCoalescer } from "../src/history/search-request";

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((nextResolve, nextReject) => {
    resolve = nextResolve;
    reject = nextReject;
  });
  return { promise, resolve, reject };
}

describe("search request coalescer", () => {
  it("shares one scan between concurrent identical requests", async () => {
    const coalescer = createSearchRequestCoalescer();
    let calls = 0;
    const gate = deferred<string>();
    const task = () => {
      calls += 1;
      return gate.promise;
    };

    const first = coalescer.run("search|예산", task);
    const second = coalescer.run("search|예산", task);
    expect(coalescer.pendingCount()).toBe(1);

    gate.resolve("ok");
    await expect(first).resolves.toBe("ok");
    await expect(second).resolves.toBe("ok");
    expect(calls).toBe(1);
    expect(coalescer.pendingCount()).toBe(0);
  });

  it("runs different requests in parallel and prefers the target", async () => {
    const coalescer = createSearchRequestCoalescer();
    const calls: string[] = [];
    const first = coalescer.run("search|예산", async () => {
      calls.push("first");
      return "first";
    });
    const second = coalescer.run("search|표결", async () => {
      calls.push("second");
      return "second";
    });

    await expect(first).resolves.toBe("first");
    await expect(second).resolves.toBe("second");
    expect(calls).toEqual(["first", "second"]);
  });

  it("starts a fresh scan after the previous one settles", async () => {
    const coalescer = createSearchRequestCoalescer();
    let calls = 0;
    const task = async () => {
      calls += 1;
      return calls;
    };

    await expect(coalescer.run("search|예산", task)).resolves.toBe(1);
    await expect(coalescer.run("search|예산", task)).resolves.toBe(2);
    expect(calls).toBe(2);
  });

  it("clears the in-flight entry when the scan fails", async () => {
    const coalescer = createSearchRequestCoalescer();
    let calls = 0;

    await expect(
      coalescer.run("search|예산", async () => {
        calls += 1;
        throw new Error("scan failed");
      }),
    ).rejects.toThrow("scan failed");
    await expect(
      coalescer.run("search|예산", async () => {
        calls += 1;
        return "recovered";
      }),
    ).resolves.toBe("recovered");
    expect(calls).toBe(2);
    expect(coalescer.pendingCount()).toBe(0);
  });
});
