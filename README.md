# CRM Conceito Ar — versão pública v13

Este pacote contém o código da versão pública do CRM identificada pelo deployment `7a2f4e80-9b36-4e38-adba-eb4abf61d0fa`, versão `a23f1755-0ab2-4921-97bd-3577d3b5150c`. O deployment consultado encaminhava 100% do tráfego para a v13. Não é uma captura de tela nem uma aplicação demonstrativa.

## O que está incluído

- `frontend/index.html`: estrutura HTML publicada, incluindo as quatro listas de contatos (Pesquisa de qualidade, Campanha 6+ meses, Contatos via telefone e Clientes sem OS).
- `frontend/style.css` e `frontend/alignment.css`: estilos publicados, inclusive as imagens incorporadas; preservam o layout original.
- `frontend/app.js` e `frontend/service-catalog.js`: JavaScript da interface e catálogo publicado, incluindo os controles e ações existentes nos cartões.
- `backend-original.mjs`: lógica do Worker extraída do bundle publicado. `worker.mjs` é o módulo completo reconstituído a partir dela e dos assets, e é o arquivo executado pelo Wrangler.
- `schema.sql`: estrutura vazia D1 reconstruída a partir do esquema do banco, sem registros de clientes; inicializa o contador técnico de revisão, omite a tabela interna da Cloudflare e inclui os padrões de datas locais explicados abaixo.
- `schema-original-somente-referencia.sql`: definições do esquema consultado, sem registros ou ajustes locais, incluindo a tabela interna; serve de referência, não de inicialização.
- `scripts/build.mjs`, `wrangler.toml`, `package.json` e `package-lock.json`: geração do Worker e execução local.

## Origem e integridade

A Cloudflare forneceu um único módulo com os arquivos da interface embutidos; portanto, os arquivos separados em `frontend/` e o processo de montagem foram organizados a partir da publicação, não recuperados como o projeto original de desenvolvimento. Os cinco arquivos separados correspondem exatamente aos textos incorporados no módulo publicado. `backend-original.mjs` preserva o trecho de backend do módulo, e a montagem gera o módulo completo.

SHA-256 do módulo `worker.mjs` reconstruído e do módulo publicado v13: `21304fa1067ff06177994d2d538f947ae8e05c4c9b1ca29809562e59770353bb`. Para verificar novamente, execute `npm run build` e confira o hash apresentado; após qualquer edição, ele deixará de ser o mesmo da publicação.

O código continua incluindo as regras e limitações da versão publicada, inclusive uma rota administrativa histórica específica; isso não significa que os dados históricos estejam incluídos. Não altere essas regras se o objetivo for reproduzir exatamente a v13. A base começa vazia e, por isso, as listas também começam vazias até que sejam cadastrados dados próprios.

**Adaptação local do esquema:** no esquema consultado, datas de criação e atualização de OS e a data de criação de serviços eram obrigatórias, mas o Worker v13 não as envia ao criar esses registros; no teste com uma base vazia e esse esquema sem alterações, essas operações retornaram erro. Para a cópia local ser executável, `schema.sql` usa `DEFAULT CURRENT_TIMESTAMP` para `service_orders.created_at`, `service_orders.updated_at` e `services.created_at`. Não foi alterado o Worker nem o banco de produção; isso é uma diferença do esquema para execução local, não uma correção publicada. O comportamento em produção não foi testado.

## Executar localmente

Requisitos: Node.js 22.12 ou superior, npm e acesso à internet para instalar as dependências. Use um terminal na pasta descompactada:

```bash
npm ci
npm run db:init
```

O segundo comando cria uma base D1 **local**, separada do site, e deve ser executado apenas na primeira configuração. Para reiniciar a base de testes, apague apenas a pasta local `.wrangler/` deste projeto e execute `npm run db:init` novamente; isso elimina os dados adicionados a essa cópia.

Crie o arquivo local de segredo `.dev.vars` com uma senha escolhida por você, sem incluí-lo em ZIPs ou no controle de versão. Em Bash, por exemplo:

```bash
read -r -s -p 'Escolha a senha local: ' CRM_PASSWORD; echo
printf 'CRM_PASSWORD=%s\n' "$CRM_PASSWORD" > .dev.vars
unset CRM_PASSWORD
```

Inicie a aplicação:

```bash
npm start
```

Abra o endereço local mostrado pelo Wrangler, normalmente `http://127.0.0.1:8787`. A autenticação HTTP do Worker usa o usuário `renata` e a senha local que você acabou de criar. A autenticação protege também os arquivos estáticos; as respostas e o HTML incluem instruções para não indexação. Pare com `Ctrl+C`.

Para reconstruir o módulo depois de editar algum arquivo separado, execute `npm run build`; `npm start` já faz isso antes de iniciar.

## Segurança e publicação

O pacote não inclui banco de dados real, clientes, senhas, tokens ou chaves de API. A configuração usa um identificador D1 neutro exclusivamente local. Não execute comandos com `--remote` nem publique este projeto sobre o Worker existente: seria necessário configurar uma base própria, um segredo separado e rever segurança e consequências antes de qualquer publicação. Mantenha a instância local acessível apenas em `127.0.0.1`; autenticação básica deve ser usada com HTTPS quando exposta numa rede.
