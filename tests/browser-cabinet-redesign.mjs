import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { ownershipFixture } from "./ownership-fixture.mjs";
import { drawing } from "./approval-demo.mjs";
import { leaveApproval, openGlobal, openProject } from "./browser-navigation.mjs";
import { action, button, notes, queue, saved, summary } from "./approval-navigation.mjs";

const { chromium } = await import(process.env.ITD_PLAYWRIGHT_MODULE || "playwright");
const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const mode = process.argv[2] || "desktop";
const mobile = mode === "mobile";
assert.ok(mobile || mode === "desktop");
const widths = mobile ? [[390,844],[360,800],[430,932]] : [[1440,1000],[1568,1000],[768,1024]];
const target = join(process.env.ITD_SCREENSHOT_DIR || join(root, "test-results", "cabinet-redesign"), mode);
await mkdir(target, {recursive:true});
const f = await ownershipFixture();
const [project] = f.projects, [stage] = project.stages;
const path = "/api/approval-center/projects/" + project.id + "/stages/" + stage.id;
const state = () => f.api(path,null,f.clients[0].cookie);
const failures = [], metrics = [], errors = [];
let browser, lastPage, step = "init";
const label = (page,text) => page.getByRole("button", {name:text});
async function frames(page) {
  await page.evaluate(async () => {await document.fonts.ready; await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));});
}
async function shot(page,key) {
  step = key; lastPage = page;
  for (const [width,height] of widths) {
    await page.setViewportSize({width,height});
    if (key.startsWith("01-") || key.startsWith("02-") || key.startsWith("07-")) {
      await page.evaluate(() => {
        window.scrollTo(0,0);
        for (const element of document.querySelectorAll('dialog[open], .ac-version-fields')) element.scrollTop=0;
      });
    }
    await frames(page);
    if (mobile && key === "03-approval-center") {
      const heading = page.locator(".ac-view-heading");
      const queueBox = await heading.locator(".ac-mobile-queue").boundingBox();
      const notesBox = await heading.locator(".ac-remarks-link").boundingBox();
      assert.ok(queueBox.x + queueBox.width <= notesBox.x + 1, "Замечания перекрывают кнопку очереди");
    }
    const thumbnailSelector = key.startsWith("02-") ? "#project-route .ac-thumbnail" :
      key.startsWith("05-") ? ".ac-package-list .ac-thumbnail" : null;
    if (thumbnailSelector) {
      for (const thumbnail of await page.locator(thumbnailSelector + ":visible").all()) {
        const inView = await thumbnail.evaluate(el => new Promise(resolve => {
          const observer = new IntersectionObserver(([entry]) => {
            observer.disconnect();
            resolve(entry.isIntersecting);
          });
          observer.observe(el);
        }));
        if (inView) {
          await thumbnail.locator("canvas").waitFor();
        }
      }
    }
    const data = await page.evaluate(() => ({
      width:innerWidth, height:innerHeight, pageWidth:document.documentElement.scrollWidth,
      viewer: [...document.querySelectorAll(".ac-sheet")].map(e=>{
        const r=e.getBoundingClientRect();return [Math.round(r.width),Math.round(r.height)];
      }).filter(v=>v[0]),
      dialog:document.querySelector("dialog[open] h2, dialog[open] h3")?.textContent || null,
      dialogOverflow:[...document.querySelectorAll("dialog[open]")].some(d=>d.scrollWidth>d.clientWidth+1),
      clippedPrimary:[...document.querySelectorAll("dialog[open] .ac-package-send")].some(button=>{
        const r=button.getBoundingClientRect();
        return r.width>0 && (r.left < -1 || r.right>innerWidth+1);
      }),
    }));
    if(data.pageWidth>width+1) failures.push({key,width,overflow:data.pageWidth-width});
    if(data.dialogOverflow || data.clippedPrimary) failures.push({key,width,dialogOverflow:data.dialogOverflow,clippedPrimary:data.clippedPrimary});
    metrics.push({key,width,...data});
    await page.screenshot({path:join(target,(mobile?"M":"D")+key+"-"+width+".png"), animations:"disabled"});
  }
  await page.setViewportSize({width:widths[0][0],height:widths[0][1]});
  console.log("captured",key);
}
async function login(admin) {
  const context = await browser.newContext({viewport:{width:widths[0][0],height:widths[0][1]},isMobile:mobile,hasTouch:mobile,deviceScaleFactor:1});
  const p = await context.newPage(); p.setDefaultTimeout(11000);
  lastPage=p;
  p.on("pageerror",e=>errors.push(e.message));
  await p.goto(f.base+"/cabinet");
  await p.locator("#login-email").fill(admin?"admin@example.test":f.clients[0].email);
  await p.locator("#login-password").fill(f.password);
  await p.locator("#login-form button[type=submit]").click();
  await openGlobal(p,admin?"workspace":"client-home");
  return p;
}
async function latest(page) {
  await openProject(page,project.id,{client:true});
  await page.locator("#project-route .overview-picker select").selectOption(String(stage.id));
  await page.locator("#tab-review").click();
  await page.locator("#approval-center").getByLabel("Этап",{exact:true}).selectOption(String(stage.id));
  await page.locator(".ac-sheet canvas").waitFor();
}
async function ready(page,n=1) {
  if(n>1) await page.getByLabel("Перейти на страницу").selectOption(String(n));
  await page.getByText("Все страницы просмотрены",{exact:true}).waitFor();
}
async function selectMaterial(p,id) {
  await queue(p);
  await p.locator(`.ac-material[data-material-id="${id}"] .ac-material-open`).click();
  await p.locator(".ac-sheet canvas").waitFor();
}
async function checkReceivedPin(studio) {
  const sheet = studio.locator(".ac-received-document .ac-sheet");
  await sheet.locator('canvas[aria-label$="страница 2"]').waitFor();
  const pin = sheet.locator(".ac-pin:visible");
  await pin.waitFor();
  await frames(studio);
  const rect = await sheet.boundingBox(), point = await pin.boundingBox();
  assert.ok(Math.abs((point.x + point.width / 2 - rect.x) / rect.width - .38) < .01);
  assert.ok(Math.abs((point.y + point.height / 2 - rect.y) / rect.height - .4) < .01);
  await pin.click();
  await studio.locator(".ac-received-notes .ac-note:focus").getByText("Поднимите розетку над рабочей поверхностью.").waitFor();
  await button(studio.locator(".ac-received-notes"), "Показать на листе").click();
  await sheet.locator(".ac-pin.is-located:visible").waitFor();
}
try {
  const filenames = ["Обмерный план","План мебели","План электрики","План перегородок","План освещения","Развёртки стен"];
  const ids = [];
  for (const title of filenames) {
    const count = title==="План электрики" ? 2 : 1;
    const added = await f.api("/api/projects/"+project.id+"/files",{
      name:title+".pdf",category:"result",stageId:stage.id,contentType:"application/pdf",review:true,data:await drawing(title,count)
    },f.admin,"POST",201);
    ids.push(added.review.materialId);
  }
  const secondStage=project.stages[1];
  await f.api("/api/projects/"+project.id+"/files", {
    name:"План кухни.pdf",category:"result",stageId:secondStage.id,contentType:"application/pdf",
    review:true,data:await drawing("План кухни",1),
  },f.admin,"POST",201);
  const secondScope="/api/approval-center/projects/"+project.id+"/stages/"+secondStage.id;
  const customer=f.clients[0].cookie;
  const initial=await f.api(secondScope,null,customer);
  const item=initial.materials[0], version=item.currentVersion;
  const draft=await f.api(secondScope+"/draft", {expectedRevision:initial.draft.revision,position:{},
    entries:[{materialId:item.id,versionId:version.id,expectedRevision:version.revision,decision:"changes_requested",comment:"Проверьте высоту столешницы.",markers:[]}]},
    customer,"PUT");
  await f.api(secondScope+"/submit",{expectedRevision:draft.revision,operationId:"layout-synthetic-studio-return",confirm:true},customer);
  const {user:designer}=await f.api("/api/me",null,f.admin);
  await f.api("/api/admin/tasks",{title:"Проверить привязки светильников", description:"Сверить монтажные высоты на плане.",
    projectId:project.id,stageId:stage.id,assigneeId:designer.id,dueDate:new Date(Date.now()+86400000).toISOString().slice(0,10),priority:"normal"},
    f.admin,"POST",201);
  browser=await chromium.launch({executablePath:process.env.ITD_CHROMIUM,headless:true});
  const studio=await login(true);
  await studio.getByText("Вы вошли в личный кабинет", {exact:true}).waitFor({state:"hidden"});
  await shot(studio,"01-studio-dashboard");
  await openProject(studio,project.id);
  const stageSelector = studio.locator("#project-route .overview-picker select");
  await stageSelector.selectOption(String(secondStage.id));
  const actionable = button(studio.locator(".project-action-card"), "Загрузить исправление");
  await actionable.waitFor();
  await shot(studio,"02-project-overview");
  await actionable.click();
  const projectRevision = studio.locator("dialog.ac-version-dialog[open]");
  await projectRevision.waitFor();
  await projectRevision.getByText("План кухни", {exact:true}).waitFor();
  await button(projectRevision, "Закрыть").click();
  await leaveApproval(studio);
  await studio.locator("#tab-overview").click();
  await stageSelector.selectOption(String(stage.id));
  let client=await login(false);
  await latest(client);
  for (const id of ids.slice(0,2)) {
    await selectMaterial(client,id);
    await ready(client);
    await client.locator(".ac-footer .ac-approve:enabled").click();
    await saved(client);
  }
  await selectMaterial(client,ids[2]);
  const missingPage = button(client, "Открыть непросмотренную страницу");
  await missingPage.waitFor();
  await frames(client);
  await client.screenshot({path:join(target,"missing-page-"+widths[0][0]+".png"),animations:"disabled"});
  await ready(client,2);
  await saved(client);
  await client.getByText("Вы вошли в личный кабинет", {exact:true}).waitFor({state:"hidden"});
  await shot(client,"03-approval-center");
  if(mobile) {
    const sheet=client.locator(".ac-view-heading").locator("..").locator(".ac-sheet").first();
    const picker=client.getByLabel("Перейти на страницу");
    await client.setViewportSize({width:844,height:390});
    await frames(client);
    assert.equal(await picker.inputValue(),"2");
    await button(client,"Увеличить масштаб").click();
    await picker.selectOption("1");
    await client.locator('.ac-sheet canvas[aria-label$="страница 1"]').waitFor();
    await picker.selectOption("2");
    await client.locator('.ac-sheet canvas[aria-label$="страница 2"]').waitFor();
    const region=await sheet.boundingBox();
    assert.ok(region.width>=500,"После увеличения чертёж в альбомной ориентации слишком мал");
    await client.screenshot({path:join(target,"M03-viewer-landscape-844.png"),animations:"disabled"});
    await button(client,"Уменьшить масштаб").click();
    await client.setViewportSize({width:390,height:844});
    assert.equal(await picker.inputValue(),"2");
  }
  await button(client,"Нужны правки").click();
  const form=client.getByRole("dialog");
  await form.locator("textarea:visible").fill("Поднимите розетку над рабочей поверхностью.");
  const files=[
    {name:"Размеры.pdf",mimeType:"application/pdf",buffer:Buffer.from(await drawing("Размеры",1),"base64")},
    {name:"Уточнение.txt",mimeType:"text/plain",buffer:Buffer.from("Новая высота розетки 1100 мм.")}
  ];
  await form.getByLabel("Прикрепить файлы",{exact:true}).setInputFiles(files);
  await form.getByRole("link").filter({hasText:files[1].name}).waitFor();
  await button(form,"Поставить отметку на документе").click();
  const box=await client.locator(".ac-sheet").boundingBox();
  await client.locator(".ac-sheet").click({position:{x:Math.round(box.width*.38),y:Math.round(box.height*.4)}});
  await form.getByText("Черновик сохранён",{exact:true}).waitFor();
  await shot(client,"04-remarks-attachments");
  await label(form,/^(Подготовить|Готово) и далее$/).click();
  await saved(client);
  await summary(client);
  const packet=client.getByRole("dialog");
  await packet.getByText(project.title+" · "+stage.title,{exact:true}).waitFor();
  await packet.getByText("Черновик",{exact:true}).waitFor();
  await packet.getByText("Материалов · 3 Вложений · 2",{exact:true}).waitFor();
  await shot(client,"05-package-review");
  await label(packet,/^Отправить \d+ решени[еяй]$/).click();
  await client.getByText(/Пакет принят/).waitFor();
  const sent=await state();
  assert.equal(sent.packages.length,1);
  assert.equal(sent.materials[2].notes[0].attachments.length,2);
  await studio.locator("#tab-review").click();
  await studio.locator("#approval-center").getByLabel("Этап",{exact:true}).selectOption(String(stage.id));
  await studio.locator(".ac-work:not([inert])").waitFor();
  await button(studio,"Ведомости").click();
  const history=studio.getByRole("dialog");
  await history.getByRole("button",{name:/Ведомость №/}).click();
  await studio.locator("dialog.ac-received-dialog[open]").getByRole("link",{name:/PDF/}).waitFor();
  if (!mobile) await checkReceivedPin(studio);
  await shot(studio,"06-received-package");
  if (mobile) {
    const received = studio.locator("dialog.ac-received-dialog");
    const scrollBody = received.locator(".ac-received-body");
    const upload = received.locator(".ac-received-footer button");
    const historyAction = button(received, "Открыть замечания и историю");
    await scrollBody.evaluate(body => { body.scrollTop = body.scrollHeight; });
    const historyBounds = await historyAction.boundingBox();
    const uploadBounds = await upload.boundingBox();
    assert.ok(historyBounds.y + historyBounds.height <= uploadBounds.y + 1,
      "Закреплённая загрузка закрыла переход в историю");
    await historyAction.click({trial:true});
    await button(received, "Чертёж").click();
    await checkReceivedPin(studio);
    await upload.click({trial:true});
  }
  await button(studio.getByRole("dialog"),"Закрыть").click();
  await selectMaterial(studio,ids[2]);
  await notes(studio);
  await button(studio,"Загрузить исправленную версию").click();
  const revision=studio.getByRole("dialog");
  await revision.getByLabel("Файл новой версии").setInputFiles({
    name:"План электрики — исправление.pdf",mimeType:"application/pdf",buffer:Buffer.from(await drawing("План электрики",2,true),"base64")});
  await revision.getByRole("radio",{name:"Исправлено",exact:true}).check();
  await revision.getByLabel("Что исправлено",{exact:true}).fill("Перенесли розетку на высоту 1100 мм.");
  if (!mobile) await revision.locator(".ac-version-preview[open] canvas").waitFor();
  await shot(studio,"07-revision-upload");
  await label(revision,/^(Отправить новую версию|Отправить версию \d+ клиенту · .+)$/).click();
  await revision.waitFor({state:"hidden"});
  assert.equal((await state()).materials[2].versions.length,2);
  await client.context().close();
  client=await login(false);
  await latest(client);
  await selectMaterial(client,ids[2]);
  await ready(client,2);
  await action(client,"Было / Стало");
  await client.locator(".ac-compare-side canvas:visible").first().waitFor();
  const originalRemark = client.locator(".ac-compare-original");
  if (mobile) {
    const settings = client.getByLabel("Настройки сравнения");
    await settings.click();
    const sync = client.getByRole("checkbox", { name: "Связать листы, масштаб и прокрутку" });
    await sync.check();
    await settings.click();
    await settings.click();
    assert.ok(await sync.isChecked());
    await sync.uncheck();
    await settings.click();
  }
  if (mobile) await originalRemark.locator(":scope > summary").click();
  await originalRemark.getByText("Поднимите розетку над рабочей поверхностью.",{exact:false}).waitFor();
  if (mobile) await originalRemark.locator(":scope > summary").click();
  const updatedSheet = client.locator(".ac-compare-side").last();
  await updatedSheet.getByLabel("Перейти на страницу").selectOption("2");
  await updatedSheet.locator('canvas[aria-label$="страница 2"]').waitFor();
  await client.locator('.ac-save[data-state="saved"]').waitFor({state:"attached"});
  await client.locator(".ac-compare-confirm:enabled").waitFor();
  await shot(client,"08-compare-confirm");
  if(mobile) {
    await client.setViewportSize({width:844,height:390});
    await frames(client);
    await client.locator('.ac-compare-tab[data-side="before"]').click();
    const before=client.locator('.ac-compare-side').first();
    await before.locator('canvas:visible').waitFor();
    await client.locator('.ac-compare-tab[data-side="after"]').click();
    const after=client.locator('.ac-compare-side').last();
    await after.locator('canvas:visible').waitFor();
    assert.ok((await after.locator('.ac-sheet').boundingBox()).width>450);
    for (const selector of [".ac-compare-confirm", ".ac-compare-reopen"]) {
      const control = client.locator(selector);
      await control.click({trial:true});
      assert.ok(await control.evaluate(el => {
        const r = el.getBoundingClientRect();
        return r.bottom <= innerHeight && r.top >= 0 && el.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2));
      }), "В альбомной ориентации недоступно действие " + selector);
    }
    await client.screenshot({path:join(target,"M08-compare-landscape-844.png"),animations:"disabled"});
    await client.setViewportSize({width:390,height:844});
    await after.locator('canvas:visible').waitFor();
  }
  console.log("8 screens", mode, "errors",errors.length,"overflow findings",failures.length);
  assert.deepEqual(errors,[]);
  assert.deepEqual(failures,[]);
} catch(e) {
  console.error("At",step, e.message);
  if(lastPage && !lastPage.isClosed()) await lastPage.screenshot({path:join(target,"diagnostic-"+step+".png")}).catch(()=>{});
  process.exitCode=1;
} finally {
  await writeFile(join(target,"checks.json"), JSON.stringify({metrics,failures,errors},null,2));
  await browser?.close();
  await f.close();
}
