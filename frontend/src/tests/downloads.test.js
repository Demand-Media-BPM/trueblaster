import { downloadCampaignCsv, downloadBulkCampaignReports } from "../utilities/downloads";
import { authFetch } from "../utilities/apiAuth";
jest.mock("../utilities/apiAuth", () => ({ authFetch: jest.fn() }));
beforeEach(() => {
  authFetch.mockReset();
  window.URL.createObjectURL = jest.fn(() => "blob:test");
  window.URL.revokeObjectURL = jest.fn();
});
test("failed API responses are not downloaded as misleading CSV files", async () => {
  authFetch.mockResolvedValue({ ok: false, json: async () => ({ error: "Please log in" }) });
  await expect(downloadCampaignCsv("Campaign + 1")).rejects.toThrow("Please log in");
  expect(window.URL.createObjectURL).not.toHaveBeenCalled();
});
test("successful exports encode the campaign name and clean up the temporary URL", async () => {
  authFetch.mockResolvedValue({
    ok: true,
    blob: async () => new Blob(["Recipient\nexample@example.com"]),
  });
  const click = jest.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
  await downloadCampaignCsv("Campaign + 1");
  expect(authFetch.mock.calls[0][0]).toContain("emailId=Campaign%20%2B%201");
  expect(click).toHaveBeenCalled();
  expect(window.URL.revokeObjectURL).toHaveBeenCalledWith("blob:test");
  click.mockRestore();
});

test('bulk exports post selected names and download only a valid workbook response',async()=>{
  jest.useFakeTimers();const click=jest.spyOn(HTMLAnchorElement.prototype,'click').mockImplementation(()=>{});
  try {
    authFetch.mockResolvedValue({ok:true,headers:{get:name=>name==='Content-Type'?'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet':'attachment; filename="reports.xlsx"'},blob:async()=>new Blob(['PK workbook'])});
    await downloadBulkCampaignReports(['Beta','Alpha']);
    expect(JSON.parse(authFetch.mock.calls[0][1].body)).toEqual({emailIds:['Beta','Alpha']});expect(authFetch.mock.calls[0][1].method).toBe('POST');
    expect(click.mock.instances[0].download).toBe('reports.xlsx');jest.runOnlyPendingTimers();expect(window.URL.revokeObjectURL).toHaveBeenCalledWith('blob:test');
  } finally {click.mockRestore();jest.useRealTimers();}
});
test('bulk API errors and unexpected HTML never become downloaded Excel files',async()=>{
  authFetch.mockResolvedValue({ok:false,json:async()=>({error:'Campaign is not accessible'})});
  await expect(downloadBulkCampaignReports(['Private'])).rejects.toThrow('Campaign is not accessible');
  authFetch.mockResolvedValue({ok:true,headers:{get:()=> 'text/html'}});
  await expect(downloadBulkCampaignReports(['Alpha'])).rejects.toThrow('did not return an Excel report');expect(window.URL.createObjectURL).not.toHaveBeenCalled();
});
