import json, os, re, sys
from html import unescape
from awscli.clidriver import create_clidriver

LONGEST = 200
ASIDE = r'(?i)(<p>)?\s*(<b>.*</b>\s*$|(<b>)?\s*this (feature )?api (is in preview|is subject|works with))'

def text(value):
    if not isinstance(value, str): return None
    parts = []
    for whole in (re.sub(r'(?is)<(note|important)>.*?</\1>', '', value), value):
        parts += [part for part in re.split(r'(?i)</p>|<ul|<note>|<important>|\n\s*\n', whole.strip()) if re.sub(r'<[^>]+>', '', part).strip()]
    value = next((part for part in parts if not re.match(ASIDE, part.strip())), parts[0] if parts else '')
    value = unescape(re.sub(r'<[^>]+>', '', value)).replace('``', '').replace('**', '')
    value = re.sub(r'\s+', ' ', re.sub(r':\w+:`([^`<]+?)\s*(?:<[^>]*>)?`_*', r'\1', value)).strip().removeprefix('>').strip()
    out = ''
    for sentence in re.split(r'(?<=[a-z\)\'"0-9]\.)\s+(?=[A-Z])', value):
        if out and len(out) + len(sentence) > LONGEST: break
        out = f'{out} {sentence}'.strip()
    return out.rstrip('.') if out else None

def entry(arg):
    kind = getattr(arg, 'cli_type_name', None) or 'string'
    action = getattr(arg, '_action', None) or getattr(arg, '_parser_action', None)
    flag = kind == 'boolean' or action in ('store_true', 'store_false', 'version')
    out = {}
    about = text(arg.documentation)
    if about: out['about'] = about
    if not flag:
        value = {'name': kind}
        model = getattr(arg, 'argument_model', None)
        choices = getattr(arg, 'choices', None) or getattr(model, 'enum', None) or getattr(getattr(model, 'member', None), 'enum', None)
        if choices: value['choices'] = [str(choice) for choice in choices]
        nargs = getattr(arg, '_nargs', None)
        if nargs in ('+', '*') or isinstance(nargs, int) and nargs > 1 or kind == 'list': value['many'] = True
        out['args'] = [value]
    return out

def fill(out, table):
    options, args = {}, []
    for name, arg in table.items():
        if getattr(arg, '_UNDOCUMENTED', False): continue
        item = entry(arg)
        if getattr(arg, 'positional_arg', False):
            value = {**(item.get('args') or [{}])[0], 'name': getattr(arg, '_synopsis', None) or name}
            value['name'] = re.sub(r'[<>\[\]]', '', value['name']).strip() or name
            if len(value['name']) > 60 or ' or ' in value['name']: value['name'] = name
            if item.get('about'): value['about'] = item['about']
            if not arg.required: value['optional'] = True
            args.append(value)
        else: options[f'--{name}'] = item
    if options: out['options'] = options
    if args: out['args'] = args

def page(source, command):
    path = source.filename or os.path.join(*getattr(command, 'lineage_names', None) or [command.name], '_description.rst')
    path = os.path.join(os.path.dirname(source.root_module.__file__), 'examples', path)
    return open(path, encoding='utf-8').read() if os.path.exists(path) else None

def visit(command, about=None):
    out = {}
    model = getattr(command, '_operation_model', None)
    described = about or (model.documentation if model else getattr(command, 'DESCRIPTION', None))
    if type(described).__name__ == '_FromFile':
        described = page(described, command)
    if hasattr(command, 'service_model') and not model: described = f'{command.service_model.metadata.get("serviceFullName") or command.name}'
    about = text(described)
    if about: out['about'] = about
    fill(out, getattr(command, 'arg_table', {}) or {})
    children = dict(getattr(command, 'subcommand_table', {}) or {})
    if children: out['commands'] = {name: visit(child) for name, child in children.items() if not getattr(child, '_UNDOCUMENTED', False) and name != 'help'}
    return out

driver = create_clidriver()
root = {'name': 'aws', 'about': 'Manage AWS services'}
fill(root, driver.arg_table)
for option in root['options'].values(): option['inherited'] = True
root['commands'] = {name: visit(command) for name, command in driver.subcommand_table.items() if name != 'help' and not getattr(command, '_UNDOCUMENTED', False)}
json.dump(root, sys.stdout)
