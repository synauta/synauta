// SPDX-License-Identifier: AGPL-3.0-only
import {createRoute, z, type OpenAPIHono} from '@hono/zod-openapi';
import {ErrorResponse, IdParam, ROOM_RULES_MAX_LENGTH, RoomRulesTemplate, RoomView, TemplateContent, TemplateFile, TemplateScope, TemplateVersion, TemplateView} from '@synauta/contracts';
import type {RoomStore} from './store.js';

const json = <T extends z.ZodType>(schema:T) => ({content:{'application/json':{schema}}});
const body = <T extends z.ZodType>(schema:T) => ({required:true,...json(schema)});
const error = {description:'Request rejected',...json(ErrorResponse)};
const responses = (schema:z.ZodType) => ({200:{description:'Success',...json(schema)},400:error,401:error,403:error,404:error,409:error,413:error});
const params = z.object({id:RoomRulesTemplate});
const version = z.strictObject({version:TemplateVersion});
const preview = z.object({
  latest:TemplateView,fromVersion:TemplateVersion,rules:z.string(),
  difference:z.object({line:z.number(),removed:z.array(z.string()),added:z.array(z.string())}),
});
const take = z.strictObject({id:RoomRulesTemplate,version:TemplateVersion,fromVersion:TemplateVersion,rules:z.string().max(ROOM_RULES_MAX_LENGTH)});

export function registerTemplates(app:OpenAPIHono, store:RoomStore, operator:(req:Request)=>Promise<boolean>) {
  const templates = store.templates;
  app.openapi(createRoute({method:'get',path:'/v1/templates',request:{query:z.object({archived:z.enum(['true','false']).optional()})},
    responses:responses(z.object({canManageSite:z.boolean(),templates:z.array(TemplateView)}))}),async c =>
    c.json({canManageSite:await operator(c.req.raw),templates:await templates.list(c.req.valid('query').archived === 'true')},200));

  app.openapi(createRoute({method:'post',path:'/v1/templates',request:{body:body(TemplateContent.extend({scope:TemplateScope}))},
    responses:responses(TemplateView)}),async c => {
    const input = c.req.valid('json');
    return c.json(await templates.create(input.scope,input,await operator(c.req.raw)),200);
  });
  app.openapi(createRoute({method:'get',path:'/v1/templates/{id}',request:{params},responses:responses(TemplateView)}),
    async c => c.json(await templates.get(c.req.valid('param').id),200));
  app.openapi(createRoute({method:'get',path:'/v1/templates/{id}/versions',request:{params},responses:responses(z.array(TemplateView))}),
    async c => c.json(await templates.history(c.req.valid('param').id),200));
  app.openapi(createRoute({method:'patch',path:'/v1/templates/{id}',request:{params,body:body(TemplateContent.extend(version.shape))},
    responses:responses(TemplateView)}),async c => {
    const input = c.req.valid('json');
    return c.json(await templates.change(c.req.valid('param').id,input.version,input,await operator(c.req.raw)),200);
  });
  app.openapi(createRoute({method:'post',path:'/v1/templates/{id}/archive',request:{params,body:body(version)},responses:responses(TemplateView)}),
    async c => c.json(await templates.change(c.req.valid('param').id,c.req.valid('json').version,null,await operator(c.req.raw)),200));
  app.openapi(createRoute({method:'post',path:'/v1/templates/{id}/copy',request:{params,body:body(z.strictObject({scope:TemplateScope,name:TemplateContent.shape.name}))},
    responses:responses(TemplateView)}),async c => {
    const source = await templates.get(c.req.valid('param').id);
    const {scope,name} = c.req.valid('json');
    return c.json(await templates.create(scope,{...source,name},await operator(c.req.raw)),200);
  });
  app.openapi(createRoute({method:'get',path:'/v1/templates/{id}/export',request:{params},responses:responses(TemplateFile)}),async c => {
    const {name,description,rules,suggestedAuthorization} = await templates.get(c.req.valid('param').id);
    c.header('Content-Disposition','attachment; filename="room-template.json"');
    return c.json({format:'synauta.room-template.v1',name,description,rules,suggestedAuthorization},200);
  });
  // The file cannot choose a destination, overwrite an id or apply rules to a room.
  app.openapi(createRoute({method:'post',path:'/v1/templates/import',request:{query:z.object({scope:TemplateScope.default('mine')}),body:body(TemplateFile)},
    responses:responses(TemplateView)}),async c =>
    c.json(await templates.create(c.req.valid('query').scope,c.req.valid('json'),await operator(c.req.raw)),200),
    (result,c) => result.success ? undefined : c.json({error:'invalid_template_file'},400));

  app.openapi(createRoute({method:'get',path:'/v1/rooms/{id}/template-update',request:{params:IdParam},responses:responses(preview.nullable())}),
    async c => c.json(await templates.preview(c.req.valid('param').id),200));
  app.openapi(createRoute({method:'post',path:'/v1/rooms/{id}/template-update',request:{params:IdParam,body:body(take)},responses:responses(RoomView)}),
    async c => c.json(await templates.take(c.req.valid('param').id,c.req.valid('json')),200));
}
