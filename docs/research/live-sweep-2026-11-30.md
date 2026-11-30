# Live sweep of every OVHcloud GET endpoint, 30 November 2026

<!-- freshness: frozen -->

Every GET operation in OVHcloud's official v1 and v2 schema (eu.api.ovh.com) was called with a real key on the ovh-eu endpoint, with one recorded result per operation. The list calls that supplied ids, and retries after a rate limit, made extra GETs. Only GET was sent, so nothing was ordered, changed or deleted. Rerun with `npm run validate:sweep`.

Path ids come from the parent list call where the account has one. Otherwise the sweep sends a probe value of the parameter's declared type (`0` for a long, a zero UUID, an enum's first value), and required query parameters get a value of their type the same way. A 404 on such a probe shows the API received a well-formed request and looked the object up. It does not show the data shape, and it does not show what the key may do with a real object.

## Tool bugs this found, fixed in 0.2.1

- `vps_price_compare` asked the EU API for every subsidiary, so its default CA and US rows always came back unavailable. Each subsidiary now goes to the API that serves it. Checked live: before, `unavailable: ["CA","US"]`; after, `CA=10.25 CAD` and `US=7.6 USD` for `vps-2025-model1`.
- `ip_list` passed any `type` filter through, and OVHcloud rejects anything outside its 16 IP types with a 400. It now refuses such a value before sending.
- `vps_quote` built `/order/cart/undefined/...` and `/item/NaN/...` paths when OVHcloud answered without a cart or item id, and an item id of `null`, `""` or `false` became item 0. It now stops with an error unless the id is a real number.

## Writes, checked without sending anything

`npm run validate:schema` checks, one by one, every request the tool suites build against the live schema. It covers the route and method (a literal path segment wins over a `{param}`, as OVHcloud routes it), path parameter types, declared and required query parameters with their values, and every body field down to nested models, enums, null rules, formats, number ranges and required flags. Each route is checked against the models of its own schema section, since the same model name can differ between sections. The requests come from the existing suites plus `test/every-tool.ts`, which calls all 57 tools with every value of every enum argument, nested ones such as DNS record types included, and with only their required arguments, billed writes allowed and confirmed against a mock. That suite fails if any call errors, so every branch it runs really builds its requests. Each request is judged against the schema of the API it went to: EU, Canada or US. Result: all 927 requests, 126 distinct shapes, conform, over 109 official routes, 28 of them writes.

The check is proven able to fail. `npm run validate:schema-proof` runs 26 rejection cases, each rejected, and 5 acceptance cases, each passed. The rejection cases are the counterexamples found in five rounds of attacking the check.

One deliberate leniency. Where the schema says `datetime`, a bare date such as `2026-10-01` passes, because OVHcloud accepts it. `/me/bill` and `/me/order` returned the same results for `2026-10-01` and `2026-10-01T00:00:00Z`, and rejected `not-a-date` with 400.

## Totals

4421 GET operations, 3799 v1 and 622 v2.

| Verdict | Count | Meaning |
|---|---|---|
| REACHED_NO_RESOURCE | 3019 | The API answered 404 for a probe value of the declared type, because the account has nothing there. |
| OK | 1170 | 200 with data. |
| NOT_FOUND | 85 | 404 on a real listed id, an account-level object the account lacks, or a probe value the API looked up and did not find. |
| REACHED_REJECTED | 56 | 400, 409 or 460: the API answered and rejected the request content. |
| SERVER_ERROR | 40 | 500 from OVHcloud. |
| FORBIDDEN | 30 | 403: reseller-only calls, paid-order checks and similar. |
| ROUTE_MISSING | 15 | 404 `Got an invalid (or empty) URL` for a route the schema lists. |
| OTHER_401 | 2 | Partner-only calls. |
| NETWORK_RESPONSE_TOO_LARGE | 2 | Answer over the 20 MB client cap. |
| OTHER_405 | 1 | Schema lists GET, the API accepts only POST. |
| OTHER_461 | 1 | Order already paid. |

## The GET routes ovh-mcp uses

The tools use 79 GET routes on the EU API, plus the public VPS catalog on the Canada and US APIs. All 79 answered in the sweep. 25 returned data and 52 returned the API's own 404 for a typed probe. The other 2 answered 404 because the probe plan code `ovhmcp-probe` is not a plan: `/order/cart/{cartId}/vps/options` and `/vps/order/rule/datacenter`. The second returned 200 when called again with a real plan code (`vps-2025-model1`). The first needs a real cart with a VPS item, which the sweep does not create.

None of the 232 answers listed below is on a route ovh-mcp uses, apart from those two.

## Routes the schema lists that answered as an invalid URL

14 of these had no synthetic path id: either they take no id, or the id came from the account's own cart list. 7 of those 14 have a required query parameter, which got a value of its declared type (`quantity=0`, the enum's first `ovhSubsidiary`, or `planCode=ovhmcp-probe`). The 15th, `/dedicated/server/virtualNetworkInterface/{uuid}`, got a well-formed zero UUID. All 15 answered `Got an invalid (or empty) URL` for this account. Most are reseller order paths, which may be served only to reseller accounts. This shows how OVHcloud answered this account, not that the routes do not exist for anyone.

| API | Route | Status | Code | Answer |
|---|---|---|---|---|
| v1 | `/dedicated/cluster/availabilities/raw` | PRODUCTION | 404 | Got an invalid (or empty) URL |
| v1 | `/dedicated/server/virtualNetworkInterface/{uuid}` | PRODUCTION | 404 | Got an invalid (or empty) URL |
| v1 | `/nutanix/availabilities/raw` | PRODUCTION | 404 | Got an invalid (or empty) URL |
| v1 | `/order/cart/{cartId}/dedicatedDirectSales` | PRODUCTION | 404 | Got an invalid (or empty) URL |
| v1 | `/order/cart/{cartId}/dedicatedDirectSales/options` | PRODUCTION | 404 | Got an invalid (or empty) URL |
| v1 | `/order/cart/{cartId}/dedicatedReseller` | PRODUCTION | 404 | Got an invalid (or empty) URL |
| v1 | `/order/cart/{cartId}/dedicatedReseller/options` | PRODUCTION | 404 | Got an invalid (or empty) URL |
| v1 | `/order/cart/{cartId}/ipReseller` | PRODUCTION | 404 | Got an invalid (or empty) URL |
| v1 | `/order/cart/{cartId}/privateCloudReseller` | PRODUCTION | 404 | Got an invalid (or empty) URL |
| v1 | `/order/cart/{cartId}/privateCloudReseller/options` | PRODUCTION | 404 | Got an invalid (or empty) URL |
| v1 | `/order/cart/{cartId}/privateCloudResellerEnterprise` | PRODUCTION | 404 | Got an invalid (or empty) URL |
| v1 | `/order/cart/{cartId}/privateCloudResellerEnterprise/options` | PRODUCTION | 404 | Got an invalid (or empty) URL |
| v1 | `/order/cart/{cartId}/vrackReseller` | PRODUCTION | 404 | Got an invalid (or empty) URL |
| v1 | `/order/catalog/formatted/privateCloudReseller` | PRODUCTION | 404 | Got an invalid (or empty) URL |
| v1 | `/order/catalog/formatted/privateCloudResellerEnterprise` | PRODUCTION | 404 | Got an invalid (or empty) URL |

## OVHcloud server errors

| API | Route | Status | Code | Answer |
|---|---|---|---|---|
| v1 | `/cloud/order/rule/availability` | PRODUCTION | 500 | Internal server error |
| v1 | `/cluster/hadoop/orderableNodeProfiles` | PRODUCTION | 500 | Internal server error |
| v1 | `/me/insight` | DEPRECATED | 500 | Internal server error |
| v1 | `/me/reverseBill` | PRODUCTION | 500 | Internal server error |
| v1 | `/order/cart/{cartId}/dbaasTimeseries` | PRODUCTION | 500 | Internal server error |
| v1 | `/order/cart/{cartId}/dedicatedCloud` | BETA | 500 | Internal server error |
| v1 | `/order/cart/{cartId}/dedicatedPciVps` | BETA | 500 | Internal server error |
| v1 | `/order/cart/{cartId}/ipSnc` | PRODUCTION | 500 | Internal server error |
| v1 | `/order/cart/{cartId}/kubernetes` | PRODUCTION | 500 | Internal server error |
| v1 | `/order/cart/{cartId}/microsoft` | BETA | 500 | Internal server error |
| v1 | `/order/cart/{cartId}/paasmon` | PRODUCTION | 500 | Internal server error |
| v1 | `/order/cart/{cartId}/sncCloudPlatform` | PRODUCTION | 500 | Internal server error |
| v1 | `/order/cart/{cartId}/sncNetworkServices` | PRODUCTION | 500 | Internal server error |
| v1 | `/order/cartServiceOption/privateCloudReseller` | PRODUCTION | 500 | Internal server error |
| v1 | `/order/cartServiceOption/privateCloudResellerEnterprise` | PRODUCTION | 500 | Internal server error |
| v1 | `/order/cartServiceOption/sncNetworkServices` | BETA | 500 | Internal server error |
| v1 | `/order/cartServiceOption/sncNetworkServices/{serviceName}` | BETA | 500 | Internal server error |
| v1 | `/order/catalog/formatted/privateCloud` | PRODUCTION | 500 | Internal server error |
| v1 | `/order/catalog/formatted/privateCloudEnterprise` | DEPRECATED | 500 | Internal server error |
| v1 | `/order/catalog/public/advisoryServicesTelecom` | PRODUCTION | 500 | Internal server error |
| v1 | `/order/catalog/public/managedCMS` | BETA | 500 | Internal server error |
| v1 | `/order/catalog/public/telephony` | PRODUCTION | 500 | Internal server error |
| v1 | `/order/catalog/public/vac` | PRODUCTION | 500 | Internal server error |
| v1 | `/service/{serviceId}/renew` | BETA | 500 | Internal server error |
| v1 | `/services/{serviceId}/billing/engagement` | BETA | 500 | Internal server error |
| v1 | `/services/{serviceId}/billing/engagement/available` | BETA | 500 | Internal server error |
| v1 | `/services/{serviceId}/billing/engagement/request` | BETA | 500 | Internal server error |
| v1 | `/services/{serviceId}/billing/invoices` | BETA | 500 | Internal server error |
| v1 | `/services/{serviceId}/billing/invoices/{invoiceId}` | BETA | 500 | Internal server error |
| v1 | `/services/{serviceId}/detach` | BETA | 500 | Internal server error |
| v1 | `/services/{serviceId}/detach/{planCode}` | BETA | 500 | Internal server error |
| v1 | `/services/{serviceId}/detach/{planCode}/options` | BETA | 500 | Internal server error |
| v1 | `/services/{serviceId}/form` | BETA | 500 | Internal server error |
| v1 | `/services/{serviceId}/form/{formName}` | BETA | 500 | Internal server error |
| v1 | `/services/{serviceId}/options` | BETA | 500 | Internal server error |
| v1 | `/services/{serviceId}/renewPeriodCapacities` | BETA | 500 | Internal server error |
| v1 | `/services/{serviceId}/technicalDetails` | BETA | 500 | Internal server error |
| v1 | `/services/{serviceId}/upgrade` | BETA | 500 | Internal server error |
| v1 | `/services/{serviceId}/upgrade/{planCode}` | BETA | 500 | Internal server error |
| v1 | `/vps/datacenter` | PRODUCTION | 500 | Internal server error |

## Rejected, forbidden and other answers

| API | Route | Status | Code | Answer |
|---|---|---|---|---|
| v1 | `/dedicatedCloud/location/{pccZone}/hostProfile` | PRODUCTION | 403 | This call is reserved to reseller customers |
| v1 | `/dedicatedCloud/location/{pccZone}/hostProfile/{id}` | PRODUCTION | 403 | This call is reserved to reseller customers |
| v1 | `/dedicatedCloud/location/{pccZone}/hypervisor` | PRODUCTION | 403 | This call is reserved to reseller customers |
| v1 | `/dedicatedCloud/location/{pccZone}/hypervisor/{shortName}` | PRODUCTION | 403 | This call is reserved to reseller customers |
| v1 | `/dedicatedCloud/location/{pccZone}/stock/host` | PRODUCTION | 403 | This call is reserved to reseller customers |
| v1 | `/dedicatedCloud/location/{pccZone}/stock/pcc` | PRODUCTION | 403 | This call is reserved to reseller customers |
| v1 | `/dedicatedCloud/location/{pccZone}/stock/zpool` | PRODUCTION | 403 | This call is reserved to reseller customers |
| v1 | `/license/cloudLinux/orderableVersions` | PRODUCTION | 403 | This Ip is not an OVH Ip |
| v1 | `/license/cpanel/orderableVersions` | PRODUCTION | 403 | This Ip is not an OVH Ip |
| v1 | `/license/directadmin/orderableVersions` | PRODUCTION | 403 | This Ip is not an OVH Ip |
| v1 | `/license/plesk/orderableVersions` | PRODUCTION | 403 | This Ip is not an OVH Ip |
| v1 | `/license/sqlserver/orderableVersions` | PRODUCTION | 403 | This Ip is not an OVH Ip |
| v1 | `/license/virtuozzo/orderableVersions` | PRODUCTION | 403 | This Ip is not an OVH Ip |
| v1 | `/license/windows/orderableVersions` | PRODUCTION | 403 | This Ip is not an OVH Ip |
| v1 | `/license/worklight/orderableVersions` | PRODUCTION | 403 | This Ip is not an OVH Ip |
| v1 | `/me/carbonCalculator/task/{taskID}` | PRODUCTION | 403 | NicBill not authorized |
| v1 | `/me/order/{orderId}/paymentMeans` | PRODUCTION | 403 | This order has already been paid |
| v1 | `/order/cartServiceOption/privateCloudReseller/{serviceName}` | PRODUCTION | 403 | This call is reserved to reseller customers |
| v1 | `/order/cartServiceOption/privateCloudResellerEnterprise/{serviceName}` | PRODUCTION | 403 | This call is reserved to reseller customers |
| v1 | `/order/email/domain/new` | DEPRECATED | 403 | Domain does not exist, unable to create an mx |
| v1 | `/order/email/domain/new/{duration}` | DEPRECATED | 403 | Domain does not exist, unable to create an mx |
| v1 | `/order/license/cpanel/new` | PRODUCTION | 403 | This Ip is not an OVH Ip |
| v1 | `/order/license/cpanel/new/{duration}` | PRODUCTION | 403 | This Ip is not an OVH Ip |
| v1 | `/order/license/plesk/new` | PRODUCTION | 403 | This Ip is not an OVH Ip |
| v1 | `/order/license/plesk/new/{duration}` | PRODUCTION | 403 | This Ip is not an OVH Ip |
| v1 | `/order/license/sqlserver/new` | PRODUCTION | 403 | This Ip is not an OVH Ip |
| v1 | `/order/license/sqlserver/new/{duration}` | PRODUCTION | 403 | This Ip is not an OVH Ip |
| v1 | `/order/license/windows/new` | PRODUCTION | 403 | This Ip is not an OVH Ip |
| v1 | `/order/license/windows/new/{duration}` | PRODUCTION | 403 | This Ip is not an OVH Ip |
| v1 | `/telephony/availableDefaultSipDomains` | PRODUCTION | 403 | Reseller account required |
| v1 | `/order/cart/{cartId}/vps` | PRODUCTION | 0 | OVHcloud sent more than 20 MB in one answer. Narrow the request. |
| v1 | `/order/catalog/public/domain` | PRODUCTION | 0 | OVHcloud sent more than 20 MB in one answer. Narrow the request. |
| v1 | `/domain/configurationRule` | PRODUCTION | 404 | No extension matching "ovhmcp-probe" found |
| v1 | `/hosting/web/localSeo/visibilityCheckResult` | PRODUCTION | 404 | Check not found or too old, please start a new one |
| v2 | `/iam/resource/{resourceURN}` | PRODUCTION | 404 | resource "00000000-0000-0000-0000-000000000000" not found |
| v1 | `/me/accessRestriction/backupCode` | PRODUCTION | 404 | The requested object (backupCode) does not exist |
| v1 | `/me/autorenew` | PRODUCTION | 404 | The requested object (autorenew) does not exist |
| v1 | `/me/fidelityAccount` | PRODUCTION | 404 | The requested object (fidelityAccount) does not exist |
| v1 | `/me/fidelityAccount/movements` | PRODUCTION | 404 | The requested object (fidelityAccount) does not exist |
| v1 | `/me/identity/group/{group}/user` | PRODUCTION | 404 | Unknown group |
| v1 | `/me/identity/provider` | PRODUCTION | 404 | No provider defined |
| v1 | `/me/order/{orderId}/associatedObject` | PRODUCTION | 404 | No associated object |
| v2 | `/networkDefense/vac/traffic` | PRODUCTION | 404 | subnet not found |
| v1 | `/order/cart/{cartId}/advisoryServicesHostingWeb/options` | BETA | 404 | Couldn't match plan for planCode 'ovhmcp-probe' |
| v1 | `/order/cart/{cartId}/advisoryServicesPublicCloud/options` | BETA | 404 | Couldn't match plan for planCode 'ovhmcp-probe' |
| v1 | `/order/cart/{cartId}/advisoryServicesTelecom/options` | BETA | 404 | Couldn't match plan for planCode 'ovhmcp-probe' |
| v1 | `/order/cart/{cartId}/analytics/options` | BETA | 404 | Couldn't match plan for planCode 'ovhmcp-probe' |
| v1 | `/order/cart/{cartId}/backupServices/options` | PRODUCTION | 404 | Couldn't match plan for planCode 'ovhmcp-probe' |
| v1 | `/order/cart/{cartId}/baremetalServers/options` | BETA | 404 | Couldn't match plan for planCode 'ovhmcp-probe' |
| v1 | `/order/cart/{cartId}/cdn/options` | PRODUCTION | 404 | Couldn't match plan for planCode 'ovhmcp-probe' |
| v1 | `/order/cart/{cartId}/cephaas/options` | PRODUCTION | 404 | Couldn't match plan for planCode 'ovhmcp-probe' |
| v1 | `/order/cart/{cartId}/cloudweb/options` | PRODUCTION | 404 | Couldn't match plan for planCode 'ovhmcp-probe' |
| v1 | `/order/cart/{cartId}/csp2/options` | PRODUCTION | 404 | Couldn't match plan for planCode 'ovhmcp-probe' |
| v1 | `/order/cart/{cartId}/dedicated/options` | BETA | 404 | Couldn't match plan for planCode 'ovhmcp-probe' |
| v1 | `/order/cart/{cartId}/dedicatedCloud/options` | BETA | 404 | Couldn't match plan for planCode 'ovhmcp-probe' |
| v1 | `/order/cart/{cartId}/dedicatedLabs/options` | BETA | 404 | Couldn't match plan for planCode 'ovhmcp-probe' |
| v1 | `/order/cart/{cartId}/dedicatedLegacy/options` | PRODUCTION | 404 | Couldn't match plan for planCode 'ovhmcp-probe' |
| v1 | `/order/cart/{cartId}/dedicatedPciVps/options` | BETA | 404 | Couldn't match plan for planCode 'ovhmcp-probe' |
| v1 | `/order/cart/{cartId}/discover/options` | PRODUCTION | 404 | Couldn't match plan for planCode 'ovhmcp-probe' |
| v1 | `/order/cart/{cartId}/dns/options` | PRODUCTION | 404 | Couldn't match plan for planCode 'ovhmcp-probe' |
| v1 | `/order/cart/{cartId}/eco/options` | PRODUCTION | 404 | Couldn't match plan for planCode 'ovhmcp-probe' |
| v1 | `/order/cart/{cartId}/emailpro/options` | PRODUCTION | 404 | Couldn't match plan for planCode 'ovhmcp-probe' |
| v1 | `/order/cart/{cartId}/exchange/options` | PRODUCTION | 404 | Couldn't match plan for planCode 'ovhmcp-probe' |
| v1 | `/order/cart/{cartId}/exchangeEnterprise/options` | PRODUCTION | 404 | Couldn't match plan for planCode 'ovhmcp-probe' |
| v1 | `/order/cart/{cartId}/ip/options` | PRODUCTION | 404 | Couldn't match plan for planCode 'ovhmcp-probe' |
| v1 | `/order/cart/{cartId}/ipLoadbalancing/options` | PRODUCTION | 404 | Couldn't match plan for planCode 'ovhmcp-probe' |
| v1 | `/order/cart/{cartId}/ipSnc/options` | PRODUCTION | 404 | Couldn't match plan for planCode 'ovhmcp-probe' |
| v1 | `/order/cart/{cartId}/ispPublic/options` | PRODUCTION | 404 | Couldn't match plan for planCode 'ovhmcp-probe' |
| v1 | `/order/cart/{cartId}/ispReseller/options` | PRODUCTION | 404 | Couldn't match plan for planCode 'ovhmcp-probe' |
| v1 | `/order/cart/{cartId}/kubernetes/options` | PRODUCTION | 404 | Couldn't match plan for planCode 'ovhmcp-probe' |
| v1 | `/order/cart/{cartId}/licensePlesk/options` | BETA | 404 | Couldn't match plan for planCode 'ovhmcp-probe' |
| v1 | `/order/cart/{cartId}/logs/options` | PRODUCTION | 404 | Couldn't match plan for planCode 'ovhmcp-probe' |
| v1 | `/order/cart/{cartId}/managedServices/options` | PRODUCTION | 404 | Couldn't match plan for planCode 'ovhmcp-probe' |
| v1 | `/order/cart/{cartId}/metrics/options` | PRODUCTION | 404 | Couldn't match plan for planCode 'ovhmcp-probe' |
| v1 | `/order/cart/{cartId}/microsoft/options` | BETA | 404 | Couldn't match plan for planCode 'ovhmcp-probe' |
| v1 | `/order/cart/{cartId}/nasha/options` | PRODUCTION | 404 | Couldn't match plan for planCode 'ovhmcp-probe' |
| v1 | `/order/cart/{cartId}/netapp/options` | PRODUCTION | 404 | Couldn't match plan for planCode 'ovhmcp-probe' |
| v1 | `/order/cart/{cartId}/nutanix/options` | PRODUCTION | 404 | Couldn't match plan for planCode 'ovhmcp-probe' |
| v1 | `/order/cart/{cartId}/office365/options` | PRODUCTION | 404 | Couldn't match plan for planCode 'ovhmcp-probe' |
| v1 | `/order/cart/{cartId}/office365Prepaid/options` | PRODUCTION | 404 | Couldn't match plan for planCode 'ovhmcp-probe' |
| v1 | `/order/cart/{cartId}/officePrepaid/options` | BETA | 404 | Couldn't match plan for planCode 'ovhmcp-probe' |
| v1 | `/order/cart/{cartId}/otb/options` | PRODUCTION | 404 | Couldn't match plan for planCode 'ovhmcp-probe' |
| v1 | `/order/cart/{cartId}/otbReseller/options` | PRODUCTION | 404 | Couldn't match plan for planCode 'ovhmcp-probe' |
| v1 | `/order/cart/{cartId}/packsProfessionalServices/options` | BETA | 404 | Couldn't match plan for planCode 'ovhmcp-probe' |
| v1 | `/order/cart/{cartId}/privateCloud/options` | PRODUCTION | 404 | Invalid planCode parameter for this product |
| v1 | `/order/cart/{cartId}/privateCloudCDI/options` | DEPRECATED | 404 | Couldn't match plan for planCode 'ovhmcp-probe' |
| v1 | `/order/cart/{cartId}/privateCloudDC/options` | DEPRECATED | 404 | Couldn't match plan for planCode 'ovhmcp-probe' |
| v1 | `/order/cart/{cartId}/privateCloudEnterprise/options` | PRODUCTION | 404 | Couldn't match plan for planCode 'ovhmcp-probe' |
| v1 | `/order/cart/{cartId}/privateCloudSDDC/options` | DEPRECATED | 404 | Couldn't match plan for planCode 'ovhmcp-probe' |
| v1 | `/order/cart/{cartId}/sharepoint/options` | PRODUCTION | 404 | Couldn't match plan for planCode 'ovhmcp-probe' |
| v1 | `/order/cart/{cartId}/sncCloudPlatform/options` | PRODUCTION | 404 | Couldn't match plan for planCode 'ovhmcp-probe' |
| v1 | `/order/cart/{cartId}/sncNetworkServices/options` | PRODUCTION | 404 | Couldn't match plan for planCode 'ovhmcp-probe' |
| v1 | `/order/cart/{cartId}/sslComodo/options` | PRODUCTION | 404 | Couldn't match plan for planCode 'ovhmcp-probe' |
| v1 | `/order/cart/{cartId}/sslGateway/options` | PRODUCTION | 404 | Couldn't match plan for planCode 'ovhmcp-probe' |
| v1 | `/order/cart/{cartId}/telephony/options` | PRODUCTION | 404 | Couldn't match plan for planCode 'ovhmcp-probe' |
| v1 | `/order/cart/{cartId}/vcdaMigration/options` | PRODUCTION | 404 | Couldn't match plan for planCode 'ovhmcp-probe' |
| v1 | `/order/cart/{cartId}/vdi/options` | PRODUCTION | 404 | Couldn't match plan for planCode 'ovhmcp-probe' |
| v1 | `/order/cart/{cartId}/veeamEnterprise/options` | PRODUCTION | 404 | Couldn't match plan for planCode 'ovhmcp-probe' |
| v1 | `/order/cart/{cartId}/veeamcc/options` | PRODUCTION | 404 | Couldn't match plan for planCode 'ovhmcp-probe' |
| v1 | `/order/cart/{cartId}/videocenter/options` | PRODUCTION | 404 | Couldn't match plan for planCode 'ovhmcp-probe' |
| v1 | `/order/cart/{cartId}/vmwareCloudDirector/options` | PRODUCTION | 404 | Couldn't match plan for planCode 'ovhmcp-probe' |
| v1 | `/order/cart/{cartId}/vmwareCloudDirectorBackup/options` | PRODUCTION | 404 | Couldn't match plan for planCode 'ovhmcp-probe' |
| v1 | `/order/cart/{cartId}/vps/options` | PRODUCTION | 404 | Couldn't match plan for planCode 'ovhmcp-probe' |
| v1 | `/order/cart/{cartId}/vrack/options` | PRODUCTION | 404 | Couldn't match plan for planCode 'ovhmcp-probe' |
| v1 | `/order/cart/{cartId}/vrackServices/options` | PRODUCTION | 404 | Couldn't match plan for planCode 'ovhmcp-probe' |
| v1 | `/order/cart/{cartId}/xdsl/options` | PRODUCTION | 404 | Couldn't match plan for planCode 'ovhmcp-probe' |
| v1 | `/order/cart/{cartId}/zimbra/options` | PRODUCTION | 404 | Couldn't match plan for planCode 'ovhmcp-probe' |
| v1 | `/order/catalog/private/domainReseller` | PRODUCTION | 404 | Catalog not found |
| v1 | `/order/catalog/private/ipSnc` | PRODUCTION | 404 | Catalog not found |
| v1 | `/order/catalog/private/plan` | PRODUCTION | 404 | product not found |
| v1 | `/order/catalog/private/sncCloudPlatform` | PRODUCTION | 404 | Catalog not found |
| v1 | `/order/catalog/public/domain/plan` | PRODUCTION | 404 | Page not found |
| v1 | `/order/catalog/public/plan` | PRODUCTION | 404 | product not found |
| v1 | `/partner` | PRODUCTION | 404 | Partner not found |
| v1 | `/startup` | PRODUCTION | 404 | Startup not found |
| v1 | `/telephony/number/specificNumbers` | PRODUCTION | 404 | The following city zone '' in country the 'be' with type 'geographic' was not found. |
| v1 | `/vps/order/rule/datacenter` | PRODUCTION | 404 | not found: plan not found |
| v1 | `/connectivity/maintenance/workPlanned/partners` | PRODUCTION | 401 | You need to be a partner to use this method |
| v1 | `/connectivity/monitoring/genericIncident/partners` | PRODUCTION | 401 | You need to be a partner to use this method |
| v1 | `/me/billing/report/consumption` | PRODUCTION | 405 | method GET is not allowed, but [POST] are |
| v1 | `/me/order/{orderId}/availableRegisteredPaymentMean` | PRODUCTION | 461 | This order has already been paid |
| v1 | `/connectivity/eligibility/recall/{id}` | PRODUCTION | 400 | id parameter is missing |
| v1 | `/connectivity/eligibility/test` | PRODUCTION | 400 | eligibilityReference must be 64 chars long |
| v1 | `/domain/data/claimNotice` | PRODUCTION | 400 | backend not found for the extension "" |
| v2 | `/finops/bucketExport/{id}` | BETA | 400 | invalid id |
| v2 | `/finops/bucketExport/{id}/event` | BETA | 400 | invalid id |
| v2 | `/finops/bucketExport/{id}/task` | BETA | 400 | invalid id |
| v2 | `/finops/bucketExport/{id}/task/{taskId}` | BETA | 400 | invalid id |
| v1 | `/hosting/web/localSeo/emailAvailability` | PRODUCTION | 400 | The email address has not a valid format |
| v1 | `/me/abuse/{id}` | BETA | 400 | Abuse ID is not correct |
| v1 | `/me/billing/group/{groupId}` | BETA | 400 | missing parameter group_id |
| v1 | `/me/billing/group/{groupId}/service` | BETA | 400 | missing parameter group_id |
| v1 | `/me/billing/group/{groupId}/service/{serviceId}` | BETA | 400 | missing parameter group_id |
| v1 | `/me/billing/purchaseOrder/{id}` | BETA | 400 | missing parameter purchase_order_id |
| v1 | `/me/billing/report/consumption/{taskId}` | PRODUCTION | 400 | taskId in path should match '^[a-z]{2}[0-9]*-[0-9]{8}-[0-9]{8}$' |
| v1 | `/me/credit/balance/{balanceName}/movement/{movementId}` | PRODUCTION | 400 | missing parameter movement_id |
| v1 | `/me/document/{id}` | PRODUCTION | 400 | [id] Given data (00000000-0000-0000-0000-000000000000) is not valid for type uuid |
| v1 | `/me/migration/{migrationId}` | BETA | 400 | missing parameter migration_id |
| v1 | `/me/migration/{migrationId}/contract` | BETA | 400 | missing parameter migration_id |
| v1 | `/me/migration/{migrationId}/contract/{contractId}` | BETA | 400 | missing parameter migration_id |
| v1 | `/me/migration/{migrationId}/contract/{contractId}/agreement` | BETA | 400 | missing parameter migration_id |
| v1 | `/me/paymentMean/bankAccount/{id}` | DEPRECATED | 400 | missing parameter id |
| v1 | `/me/paymentMean/creditCard/{id}` | DEPRECATED | 400 | missing parameter payment_method_id |
| v1 | `/me/paymentMean/deferredPaymentAccount/{id}` | PRODUCTION | 400 | missing parameter payment_method_id |
| v1 | `/newAccount/area` | PRODUCTION | 400 | Invalid country |
| v1 | `/newAccount/corporationType` | PRODUCTION | 400 | Invalid country |
| v1 | `/newAccount/creationRules` | PRODUCTION | 400 | This legal form (administration) is not valid for that country (WORLD) |
| v1 | `/newAccount/legalform` | PRODUCTION | 400 | Invalid country |
| v1 | `/nutanix/availabilities` | PRODUCTION | 400 | quantity in query should be greater than or equal to 3 |
| v1 | `/nutanix/availableVersions` | PRODUCTION | 400 | Bad Request |
| v1 | `/order/cart/{cartId}/domain` | PRODUCTION | 400 | Some parameters are invalid in the request: check failed |
| v1 | `/order/cart/{cartId}/domain/options` | PRODUCTION | 400 | Some parameters are invalid in the request: check failed |
| v1 | `/order/cart/{cartId}/managedCMS/options` | PRODUCTION | 400 | plan_code "ovhmcp-probe" parameter invalid |
| v1 | `/order/cart/{cartId}/webHosting/options` | PRODUCTION | 400 | plan_code "ovhmcp-probe" parameter invalid |
| v1 | `/order/catalog/formatted/ispPublic` | PRODUCTION | 400 | unsupported ovhSubsidiary "CZ": this catalog is only sold on FR |
| v1 | `/order/catalog/formatted/managedCMS` | PRODUCTION | 400 | unsupported ovhSubsidiary "CZ": this catalog is only sold on FR, ES, PL |
| v1 | `/order/catalog/formatted/otb` | PRODUCTION | 400 | unsupported ovhSubsidiary "CZ": this catalog is only sold on FR |
| v1 | `/order/catalog/formatted/telephony` | PRODUCTION | 400 | unsupported ovhSubsidiary "CZ": this catalog is only sold on FR |
| v1 | `/order/catalog/plancodes/list` | PRODUCTION | 400 | unknown catalog "ovhmcp-probe", see /public/catalog/list |
| v1 | `/order/catalog/private/privateCloud` | PRODUCTION | 400 | invalid catalog name ovhmcp-probe |
| v1 | `/order/catalog/tokens/price` | PRODUCTION | 400 | binding error: Key: 'TokensInput.PlanCodes' Error:Field validation for 'PlanCodes' failed  |
| v1 | `/order/catalog/tokens/specs` | PRODUCTION | 400 | binding error: Key: 'TokensInput.PlanCodes' Error:Field validation for 'PlanCodes' failed  |
| v1 | `/order/domain/zone/new` | DEPRECATED | 400 | Invalid domain name: ovhmcp-probe |
| v1 | `/order/license/office/new` | PRODUCTION | 400 | At least one office pro plus or business license required |
| v1 | `/order/license/office/new/{duration}` | PRODUCTION | 400 | At least one office pro plus or business license required |
| v1 | `/order/overTheBox/new` | PRODUCTION | 400 | Invalid offer ovhmcp-probe, should be one of: starter.v1, business.v1 |
| v1 | `/order/overTheBox/new/{duration}` | PRODUCTION | 400 | Invalid offer ovhmcp-probe, should be one of: starter.v1, business.v1 |
| v1 | `/order/saas/csp2/new` | PRODUCTION | 400 | At least one office pro plus or business license required |
| v1 | `/order/saas/csp2/new/{duration}` | PRODUCTION | 400 | At least one office pro plus or business license required |
| v1 | `/order/sms/new` | PRODUCTION | 400 | Quantity must be at least 100 credits |
| v1 | `/order/telephony/new` | PRODUCTION | 400 | Billing country is not available |
| v1 | `/order/telephony/spare/new` | PRODUCTION | 400 | Valid contact ID is mandatory |
| v1 | `/order/xdsl/spare/new` | PRODUCTION | 400 | Valid contact ID is mandatory |
| v1 | `/sslGateway/eligibility` | PRODUCTION | 400 | Domain ovhmcp-probe does not exist |
| v1 | `/telephony/directories/availableZipCodes` | PRODUCTION | 400 | This number doesn't belong to OVH |
| v1 | `/telephony/line/offer/phones` | PRODUCTION | 400 | The following offer 'ovhmcp-probe' is not valid, should be one of: trunk.landLine.40.unlim |
| v1 | `/telephony/searchServices` | PRODUCTION | 400 | [_whereConstruction] In column `name`, operator is 'in', you should give an arrayref NOT E |
