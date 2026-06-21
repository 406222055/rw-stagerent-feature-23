const state = {
  inventory: [],
  orders: [],
  dashboard: {},
  archivedOrders: [],
};

const statusText = {
  reserved: "待出库",
  outbound: "已出库",
  returned: "待结算",
  settled: "已结算",
  canceled: "已取消",
};

const money = new Intl.NumberFormat("zh-CN", { style: "currency", currency: "CNY" });

document.addEventListener("DOMContentLoaded", () => {
  const start = new Date();
  const end = new Date();
  end.setDate(end.getDate() + 2);
  document.querySelector("[name=startDate]").valueAsDate = start;
  document.querySelector("[name=endDate]").valueAsDate = end;
  document.getElementById("refreshBtn").addEventListener("click", loadOverview);
  document.getElementById("statusFilter").addEventListener("change", renderOrders);
  document.getElementById("orderForm").addEventListener("submit", createOrder);
  loadOverview();
});

async function loadOverview() {
  const data = await request("/api/overview");
  state.inventory = data.inventory;
  state.orders = data.orders;
  state.dashboard = data.dashboard;
  renderMetrics();
  renderInventoryPicker();
  renderOrders();
}

function renderMetrics() {
  const metrics = [
    ["进行中订单", state.dashboard.activeOrders || 0],
    ["待结算订单", state.dashboard.toSettle || 0],
    ["应收金额", money.format(state.dashboard.monthlyDue || 0)],
    ["占用押金", money.format(state.dashboard.depositHeld || 0)],
  ];
  document.getElementById("metrics").innerHTML = metrics.map(([label, value]) => `
    <article class="metric"><span>${label} <small class="archived-note">（不含归档）</small></span><strong>${value}</strong></article>
  `).join("");
}

function renderInventoryPicker() {
  document.getElementById("inventoryPicker").innerHTML = state.inventory.map(item => `
    <div class="equip-row">
      <div>
        <strong>${item.name}</strong>
        <small>可用 ${item.available}/${item.stock}，日租 ${money.format(item.dailyRate)}</small>
      </div>
      <input type="number" min="0" max="${item.available}" value="0" data-equipment="${item.id}" aria-label="${item.name} 数量">
    </div>
  `).join("");
}

function renderOrders() {
  const filter = document.getElementById("statusFilter").value;
  const orders = filter ? state.orders.filter(order => order.status === filter) : state.orders;
  document.getElementById("orders").innerHTML = orders.map(order => {
    const items = order.lines.map(line => {
      const equipment = state.inventory.find(item => item.id === line.equipmentId);
      return `<li>${equipment ? equipment.name : line.equipmentId} × ${line.quantity}</li>`;
    }).join("");
    const events = order.events.slice(-4).reverse().map(event => `<li>${event.action}：${event.note}</li>`).join("");
    return `
      <article class="order">
        <div class="order-head">
          <div>
            <h3>${order.id} · ${order.clientName}</h3>
            <p>${order.eventName}｜${order.startDate} 至 ${order.endDate}</p>
          </div>
          <span class="status">${statusText[order.status] || order.status}</span>
        </div>
        <div class="summary">
          <div><span>应收</span><strong>${money.format(order.payableAmount)}</strong></div>
          <div><span>押金</span><strong>${money.format(order.deposit)}</strong></div>
          <div><span>损耗</span><strong>${money.format(order.damageFee)}</strong></div>
          <div><span>退还</span><strong>${money.format(order.refundAmount)}</strong></div>
        </div>
        <ul class="items">${items}</ul>
        <ul class="events">${events}</ul>
        <div class="actions">${renderActions(order)}</div>
      </article>
    `;
  }).join("") || `<p>没有符合条件的订单。</p>`;
}

function renderActions(order) {
  const actions = [];
  if (order.status === "reserved") {
    actions.push(`<button class="secondary" onclick="outbound('${order.id}')">确认出库</button>`);
    actions.push(`<button class="danger" onclick="cancelOrder('${order.id}')">取消订单</button>`);
  }
  if (order.status === "outbound") {
    actions.push(`<button class="secondary" onclick="returnOrder('${order.id}')">登记归还</button>`);
    actions.push(`<button class="danger" onclick="cancelOrder('${order.id}')">取消并回滚库存</button>`);
  }
  if (order.status === "returned") {
    actions.push(`<button class="primary" onclick="settleOrder('${order.id}')">完成结算</button>`);
  }
  return actions.join("");
}

async function createOrder(event) {
  event.preventDefault();
  const form = new FormData(event.currentTarget);
  const lines = [...document.querySelectorAll("[data-equipment]")]
    .map(input => ({ equipmentId: input.dataset.equipment, quantity: Number(input.value) }))
    .filter(line => line.quantity > 0);
  await request("/api/orders", {
    method: "POST",
    body: JSON.stringify({
      clientName: form.get("clientName"),
      eventName: form.get("eventName"),
      startDate: form.get("startDate"),
      endDate: form.get("endDate"),
      deposit: Number(form.get("deposit")),
      transportFee: Number(form.get("transportFee")),
      setupFee: Number(form.get("setupFee")),
      discount: Number(form.get("discount")),
      lines,
    }),
  });
  toast("订单已创建，刷新后仍会保留。");
  event.currentTarget.reset();
  loadOverview();
}

async function outbound(id) {
  await request(`/api/orders/${id}/outbound`, { method: "POST" });
  toast("已出库，库存已扣减。");
  loadOverview();
}

async function returnOrder(id) {
  const order = state.orders.find(item => item.id === id);
  const damaged = [];
  for (const line of order.lines) {
    const equipment = state.inventory.find(item => item.id === line.equipmentId);
    const value = prompt(`${equipment ? equipment.name : line.equipmentId} 损坏数量，订单数量 ${line.quantity}`, "0");
    const quantity = Number(value || 0);
    if (quantity > 0) damaged.push({ equipmentId: line.equipmentId, quantity });
  }
  const actualReturn = prompt("实际归还日期，晚于结束日期会产生逾期费", new Date().toISOString().slice(0, 10));
  await request(`/api/orders/${id}/return`, {
    method: "POST",
    body: JSON.stringify({ damagedItems: damaged, actualReturn, note: "前端登记归还" }),
  });
  toast("归还已登记，库存已恢复并重算损耗/逾期。");
  loadOverview();
}

async function settleOrder(id) {
  const note = prompt("结算备注", "财务确认应收和押金退还");
  await request(`/api/orders/${id}/settle`, { method: "POST", body: JSON.stringify({ note }) });
  toast("订单已结算。");
  loadOverview();
}

async function cancelOrder(id) {
  const fee = Number(prompt("取消费，不能超过押金", "300") || 0);
  const reason = prompt("取消原因", "客户调整活动计划");
  await request(`/api/orders/${id}/cancel`, { method: "POST", body: JSON.stringify({ fee, reason }) });
  toast("订单已取消，已出库订单会恢复库存。");
  loadOverview();
}

async function request(url, options = {}) {
  const response = await fetch(url, {
    headers: { "Content-Type": "application/json" },
    ...options,
  });
  const data = await response.json();
  if (!response.ok) {
    toast(data.error || "请求失败");
    throw new Error(data.error || "request failed");
  }
  return data;
}

function toast(message) {
  const box = document.getElementById("toast");
  box.textContent = message;
  box.hidden = false;
  clearTimeout(window.toastTimer);
  window.toastTimer = setTimeout(() => {
    box.hidden = true;
  }, 2600);
}

function switchTab(tab) {
  document.querySelectorAll(".tab-btn").forEach(btn => {
    btn.classList.toggle("active", btn.dataset.tab === tab);
  });
  document.getElementById("tabMain").hidden = tab !== "main";
  document.getElementById("tabArchive").hidden = tab !== "archive";
  if (tab === "archive") {
    searchArchive();
  }
}

async function previewArchive() {
  const data = await request("/api/archive/preview");
  const previewEl = document.getElementById("archivePreview");
  const confirmEl = document.getElementById("archiveConfirm");
  const resultEl = document.getElementById("archiveResult");
  resultEl.hidden = true;
  if (data.total === 0) {
    previewEl.innerHTML = "<p>当前没有可归档的订单。</p>";
    previewEl.hidden = false;
    confirmEl.hidden = true;
    return;
  }
  let html = `<p>共 <strong>${data.total}</strong> 笔三个月前的旧订单，其中 <strong>${data.eligible}</strong> 笔可归档，<strong>${data.skipped}</strong> 笔因状态不符将跳过。</p>`;
  html += "<table class='archive-table'><thead><tr><th>订单号</th><th>客户</th><th>活动</th><th>状态</th><th>更新时间</th><th>归档</th></tr></thead><tbody>";
  data.items.forEach(item => {
    const tag = item.skipped
      ? `<span class="skip-tag">跳过：${item.skipReason}</span>`
      : '<span class="ok-tag">可归档</span>';
    html += `<tr><td>${item.id}</td><td>${item.clientName}</td><td>${item.eventName}</td><td>${statusText[item.status] || item.status}</td><td>${formatDate(item.updatedAt)}</td><td>${tag}</td></tr>`;
  });
  html += "</tbody></table>";
  previewEl.innerHTML = html;
  previewEl.hidden = false;
  confirmEl.hidden = data.eligible === 0;
}

function formatDate(iso) {
  if (!iso) return "";
  const d = new Date(iso);
  if (isNaN(d)) return iso;
  return d.toLocaleDateString("zh-CN");
}

function cancelArchive() {
  document.getElementById("archivePreview").hidden = true;
  document.getElementById("archiveConfirm").hidden = true;
  document.getElementById("archiveResult").hidden = true;
}

async function executeArchive() {
  if (!confirm("确认归档？归档后订单将从主列表移除，但可在归档查询中查看。")) return;
  const data = await request("/api/archive/execute", { method: "POST" });
  const resultEl = document.getElementById("archiveResult");
  let html = `<p>归档完成：共处理 <strong>${data.total}</strong> 笔，成功归档 <strong>${data.archived}</strong> 笔，跳过 <strong>${data.skipped}</strong> 笔。</p>`;
  html += "<table class='archive-table'><thead><tr><th>订单号</th><th>客户</th><th>结果</th></tr></thead><tbody>";
  data.items.forEach(item => {
    const tag = item.archived
      ? '<span class="ok-tag">已归档</span>'
      : `<span class="skip-tag">跳过：${item.skipReason}</span>`;
    html += `<tr><td>${item.id}</td><td>${item.clientName}</td><td>${tag}</td></tr>`;
  });
  html += "</tbody></table>";
  resultEl.innerHTML = html;
  resultEl.hidden = false;
  document.getElementById("archiveConfirm").hidden = true;
  loadOverview();
}

async function searchArchive() {
  const month = document.getElementById("archiveMonthFilter").value;
  const clientName = document.getElementById("archiveClientFilter").value.trim();
  const params = new URLSearchParams();
  if (month) params.set("month", month);
  if (clientName) params.set("clientName", clientName);
  const url = "/api/archive/orders" + (params.toString() ? "?" + params.toString() : "");
  const data = await request(url);
  state.archivedOrders = data;
  renderArchivedOrders();
}

function renderArchivedOrders() {
  const container = document.getElementById("archivedOrders");
  if (!state.archivedOrders.length) {
    container.innerHTML = "<p>没有符合条件的归档订单。</p>";
    return;
  }
  container.innerHTML = state.archivedOrders.map(order => {
    const items = order.lines.map(line => {
      const equipment = state.inventory.find(item => item.id === line.equipmentId);
      return `<li>${equipment ? equipment.name : line.equipmentId} × ${line.quantity}</li>`;
    }).join("");
    const events = order.events.slice(-4).reverse().map(event => `<li>${event.action}：${event.note}</li>`).join("");
    return `
      <article class="order archived-order" onclick="viewArchivedDetail('${order.id}')">
        <div class="order-head">
          <div>
            <h3>${order.id} · ${order.clientName}</h3>
            <p>${order.eventName}｜${order.startDate} 至 ${order.endDate}</p>
          </div>
          <div>
            <span class="status">${statusText[order.status] || order.status}</span>
            <span class="status archived-tag">已归档</span>
          </div>
        </div>
        <div class="summary">
          <div><span>应收</span><strong>${money.format(order.payableAmount)}</strong></div>
          <div><span>押金</span><strong>${money.format(order.deposit)}</strong></div>
          <div><span>损耗</span><strong>${money.format(order.damageFee)}</strong></div>
          <div><span>退还</span><strong>${money.format(order.refundAmount)}</strong></div>
        </div>
        <ul class="items">${items}</ul>
        <ul class="events">${events}</ul>
        <div class="archived-hint">点击查看详情（只读）</div>
      </article>
    `;
  }).join("");
}

async function viewArchivedDetail(id) {
  const order = await request(`/api/archive/orders/${id}`);
  const items = order.lines.map(line => {
    const equipment = state.inventory.find(item => item.id === line.equipmentId);
    return `<li>${equipment ? equipment.name : line.equipmentId} × ${line.quantity}</li>`;
  }).join("");
  const charges = (order.charges || []).map(c => `<li>${c.label}：${money.format(c.amount)}</li>`).join("");
  const events = order.events.map(event => `<li>${formatDate(event.at)} ${event.action}：${event.note}</li>`).join("");
  const html = `
    <div class="modal-overlay" onclick="closeModal()">
      <div class="modal" onclick="event.stopPropagation()">
        <div class="modal-head">
          <h2>归档订单详情 ${order.id}</h2>
          <button class="icon-button" onclick="closeModal()">✕</button>
        </div>
        <div class="modal-body">
          <div class="detail-grid">
            <div><span>客户名称</span><strong>${order.clientName}</strong></div>
            <div><span>活动名称</span><strong>${order.eventName}</strong></div>
            <div><span>开始日期</span><strong>${order.startDate}</strong></div>
            <div><span>结束日期</span><strong>${order.endDate}</strong></div>
            <div><span>状态</span><strong>${statusText[order.status] || order.status}</strong></div>
            <div><span>归档时间</span><strong>${formatDate(order.archivedAt)}</strong></div>
          </div>
          <h3>费用明细</h3>
          <ul class="detail-list">${charges}</ul>
          <div class="summary">
            <div><span>应收</span><strong>${money.format(order.payableAmount)}</strong></div>
            <div><span>押金</span><strong>${money.format(order.deposit)}</strong></div>
            <div><span>损耗</span><strong>${money.format(order.damageFee)}</strong></div>
            <div><span>退还</span><strong>${money.format(order.refundAmount)}</strong></div>
          </div>
          <h3>设备清单</h3>
          <ul class="detail-list">${items}</ul>
          <h3>操作记录</h3>
          <ul class="detail-list events-detail">${events}</ul>
          <div class="archived-hint">此订单已归档，不可编辑</div>
        </div>
      </div>
    </div>
  `;
  const existing = document.getElementById("archivedModal");
  if (existing) existing.remove();
  const wrapper = document.createElement("div");
  wrapper.id = "archivedModal";
  wrapper.innerHTML = html;
  document.body.appendChild(wrapper);
}

function closeModal() {
  const modal = document.getElementById("archivedModal");
  if (modal) modal.remove();
}
