// Playwright CLI run-code, with the local workbench already open.
// Explicitly mock collection capability and the execution response; never start Linux work.
async page => {
  const base = new URL(page.url()).origin;
  const routes = [
    ['/labs/3.3?replay=demand512', 'demand512'],
    ['/labs/3.3?replay=stack', 'stack'],
    ['/#topic=baseline', 'lesson-cow'],
    ['/#topic=thp', 'recheck'],
  ];
  const requests = [];
  const busy = '测试：已有实验正在运行';
  const intercept = async route => {
    requests.push(route.request().postDataJSON().mode);
    await route.fulfill({status: 409, json: {error: busy}});
  };
  const capability = async route => {
    const config = await (await route.fetch()).json();
    await route.fulfill({json: {...config, executor: 'openeuler-vm'}});
  };
  await page.route('**/api/config', capability);
  await page.route('**/api/run', intercept);
  try {
    for (const [path, mode] of routes) {
      await page.goto(base + path);
      await page.locator('.seq-steps button').last().click();
      if (mode === 'recheck') await page.locator('#thp-recipe').selectOption('advice-sparse');
      const practice = page.locator('.lesson-practice');
      const button = practice.locator('[data-lesson-run]');
      if (mode === 'demand512' || mode === 'stack') {
        if (await button.isVisible()) throw new Error('重新采集应默认折叠');
        await page.locator('.memory-retry > summary').click();
      }
      const start = requests.length;
      await button.click();
      await practice.getByRole('status').getByText(busy, {exact: true}).waitFor({timeout: 5000});
      if (requests.length !== start + 1 || requests[start] !== mode || !await button.isEnabled()) {
        throw new Error('复做请求或重试按钮异常：' + path);
      }
    }
  } finally {
    await page.unroute('**/api/run', intercept);
    await page.unroute('**/api/config', capability);
  }
  return requests;
}
