# Live sweep of every OVHcloud GET endpoint, 30 November 2026

<!-- freshness: frozen -->

Every GET operation in OVHcloud's official v1 and v2 schema (eu.api.ovh.com) was called once with a real key on the ovh-eu endpoint. Only GET was sent, so nothing was ordered, changed or deleted. Rerun with `npm run validate:sweep`.

The write side was checked without sending anything: `npm run validate:schema` checks, one by one, every request the tool suites build against the live schema. That covers the route and method (a literal path segment wins over a `{param}`, as OVHcloud routes it), declared and required query parameters, and every body field down to nested models, enums and required flags. Result: all 513 requests, 88 distinct shapes, conform, over 83 official routes, 19 of them writes. `test/schema-conformance-proof.ts` shows the check can fail: 10 known-bad requests are each rejected and 2 good ones pass.

## Totals

4421 GET operations, 3799 v1 and 622 v2.

| Verdict | Count | Meaning |
|---|---|---|
| REACHED_NO_RESOURCE | 2135 | Route answered. The account has nothing at that path, so a probe id got the API's own 404. |
| REACHED_REJECTED | 1751 | Route answered and rejected the input, usually a required query parameter the sweep does not send (400, 409, 460). |
| OK | 475 | Route answered 200 with data. |
| SERVER_ERROR | 18 | OVHcloud answered 500. Their side. |
| ROUTE_MISSING | 15 | In the official schema, but OVHcloud answers `Got an invalid (or empty) URL`. Their schema lists a route the API does not serve for this account. |
| NOT_FOUND | 11 | 404 on a real id or an account-level object the account does not have. |
| FORBIDDEN | 11 | 403. Reseller-only calls and paid-order checks. |
| OTHER_401 | 2 | Partner-only calls. |
| OTHER_405 | 1 | Schema lists GET, the API accepts only POST. |
| OTHER_461 | 1 | Order already paid. |
| NETWORK_RESPONSE_TOO_LARGE | 1 | Answer over the 20 MB client cap. |

The account holds no running services, so most routes that need an id were reached with a probe value. A clean 404 or 400 from the API proves the route exists, is signed correctly and is authorised, without proving its data shape.

## The 64 GET routes ovh-mcp uses

All 64 answered. 19 returned data, 39 returned the API's own 404 for a probe id, and 6 rejected the sweep's missing query parameters. Those six were then called with their real parameters, and the three that need no live resource returned 200 (`/order/catalog/public/vps`, `/order/catalog/public/cloud`, `/vps/order/rule/datacenter`). The other three need a real database, service or cart id.

None of the 60 non-routine answers below is on a route ovh-mcp uses.

## Schema routes OVHcloud does not serve

| API | Route | Status | Answer |
|---|---|---|---|
| v1 | `/dedicated/cluster/availabilities/raw` | PRODUCTION | Got an invalid (or empty) URL |
| v1 | `/dedicated/server/virtualNetworkInterface/{uuid}` | PRODUCTION | Got an invalid (or empty) URL |
| v1 | `/nutanix/availabilities/raw` | PRODUCTION | Got an invalid (or empty) URL |
| v1 | `/order/cart/{cartId}/dedicatedDirectSales` | PRODUCTION | Got an invalid (or empty) URL |
| v1 | `/order/cart/{cartId}/dedicatedDirectSales/options` | PRODUCTION | Got an invalid (or empty) URL |
| v1 | `/order/cart/{cartId}/dedicatedReseller` | PRODUCTION | Got an invalid (or empty) URL |
| v1 | `/order/cart/{cartId}/dedicatedReseller/options` | PRODUCTION | Got an invalid (or empty) URL |
| v1 | `/order/cart/{cartId}/ipReseller` | PRODUCTION | Got an invalid (or empty) URL |
| v1 | `/order/cart/{cartId}/privateCloudReseller` | PRODUCTION | Got an invalid (or empty) URL |
| v1 | `/order/cart/{cartId}/privateCloudReseller/options` | PRODUCTION | Got an invalid (or empty) URL |
| v1 | `/order/cart/{cartId}/privateCloudResellerEnterprise` | PRODUCTION | Got an invalid (or empty) URL |
| v1 | `/order/cart/{cartId}/privateCloudResellerEnterprise/options` | PRODUCTION | Got an invalid (or empty) URL |
| v1 | `/order/cart/{cartId}/vrackReseller` | PRODUCTION | Got an invalid (or empty) URL |
| v1 | `/order/catalog/formatted/privateCloudReseller` | PRODUCTION | Got an invalid (or empty) URL |
| v1 | `/order/catalog/formatted/privateCloudResellerEnterprise` | PRODUCTION | Got an invalid (or empty) URL |

## OVHcloud server errors

| API | Route | Status | Answer |
|---|---|---|---|
| v1 | `/cluster/hadoop/orderableNodeProfiles` | PRODUCTION | Internal server error |
| v1 | `/me/insight` | DEPRECATED | Internal server error |
| v1 | `/me/reverseBill` | PRODUCTION | Internal server error |
| v1 | `/order/cart/{cartId}/dbaasTimeseries` | PRODUCTION | Internal server error |
| v1 | `/order/cart/{cartId}/dedicatedCloud` | BETA | Internal server error |
| v1 | `/order/cart/{cartId}/dedicatedPciVps` | BETA | Internal server error |
| v1 | `/order/cart/{cartId}/ipSnc` | PRODUCTION | Internal server error |
| v1 | `/order/cart/{cartId}/kubernetes` | PRODUCTION | Internal server error |
| v1 | `/order/cart/{cartId}/microsoft` | BETA | Internal server error |
| v1 | `/order/cart/{cartId}/paasmon` | PRODUCTION | Internal server error |
| v1 | `/order/cart/{cartId}/sncCloudPlatform` | PRODUCTION | Internal server error |
| v1 | `/order/cart/{cartId}/sncNetworkServices` | PRODUCTION | Internal server error |
| v1 | `/order/cartServiceOption/privateCloudReseller` | PRODUCTION | Internal server error |
| v1 | `/order/cartServiceOption/privateCloudResellerEnterprise` | PRODUCTION | Internal server error |
| v1 | `/order/cartServiceOption/sncNetworkServices` | BETA | Internal server error |
| v1 | `/order/cartServiceOption/sncNetworkServices/{serviceName}` | BETA | Internal server error |
| v1 | `/service/{serviceId}/renew` | BETA | Internal server error |
| v1 | `/vps/datacenter` | PRODUCTION | Internal server error |

## Other answers

| API | Route | Status | Answer |
|---|---|---|---|
| v1 | `/dedicatedCloud/location/{pccZone}/hostProfile` | PRODUCTION | This call is reserved to reseller customers |
| v1 | `/dedicatedCloud/location/{pccZone}/hostProfile/{id}` | PRODUCTION | This call is reserved to reseller customers |
| v1 | `/dedicatedCloud/location/{pccZone}/hypervisor` | PRODUCTION | This call is reserved to reseller customers |
| v1 | `/dedicatedCloud/location/{pccZone}/hypervisor/{shortName}` | PRODUCTION | This call is reserved to reseller customers |
| v1 | `/dedicatedCloud/location/{pccZone}/stock/host` | PRODUCTION | This call is reserved to reseller customers |
| v1 | `/dedicatedCloud/location/{pccZone}/stock/pcc` | PRODUCTION | This call is reserved to reseller customers |
| v1 | `/dedicatedCloud/location/{pccZone}/stock/zpool` | PRODUCTION | This call is reserved to reseller customers |
| v1 | `/me/carbonCalculator/task/{taskID}` | PRODUCTION | NicBill not authorized |
| v1 | `/me/order/{orderId}/paymentMeans` | PRODUCTION | This order has already been paid |
| v1 | `/order/cartServiceOption/privateCloudReseller/{serviceName}` | PRODUCTION | This call is reserved to reseller customers |
| v1 | `/order/cartServiceOption/privateCloudResellerEnterprise/{serviceName}` | PRODUCTION | This call is reserved to reseller customers |
| v1 | `/dedicated/server/osAvailabilities` | PRODUCTION | object not found |
| v2 | `/iam/resource/{resourceURN}` | PRODUCTION | resource "00000000-0000-0000-0000-000000000000" not found |
| v1 | `/me/accessRestriction/backupCode` | PRODUCTION | The requested object (backupCode) does not exist |
| v1 | `/me/autorenew` | PRODUCTION | The requested object (autorenew) does not exist |
| v1 | `/me/fidelityAccount` | PRODUCTION | The requested object (fidelityAccount) does not exist |
| v1 | `/me/fidelityAccount/movements` | PRODUCTION | The requested object (fidelityAccount) does not exist |
| v1 | `/me/identity/group/{group}/user` | PRODUCTION | Unknown group |
| v1 | `/me/identity/provider` | PRODUCTION | No provider defined |
| v1 | `/me/order/{orderId}/associatedObject` | PRODUCTION | No associated object |
| v1 | `/partner` | PRODUCTION | Partner not found |
| v1 | `/startup` | PRODUCTION | Startup not found |
| v1 | `/connectivity/maintenance/workPlanned/partners` | PRODUCTION | You need to be a partner to use this method |
| v1 | `/connectivity/monitoring/genericIncident/partners` | PRODUCTION | You need to be a partner to use this method |
| v1 | `/me/billing/report/consumption` | PRODUCTION | method GET is not allowed, but [POST] are |
| v1 | `/me/order/{orderId}/availableRegisteredPaymentMean` | PRODUCTION | This order has already been paid |
| v1 | `/order/cart/{cartId}/vps` | PRODUCTION | OVHcloud sent more than 20 MB in one answer. Narrow the request. |
