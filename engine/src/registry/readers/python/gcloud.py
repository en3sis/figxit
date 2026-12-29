import json, re, subprocess, sys, tempfile
LONGEST = 200
REMOTE = re.compile(r'(?i)(^|[^a-z])(path|folder|directory|dir)s?$')
LOCAL = re.compile(r'(?i)\b(files?|local|disk)\b')

def text(value):
    if not value: return None
    value = re.split(r'\n\s*(?:\+\s*)?\n|\n\+\n|:\n', value.strip())[0]
    value = re.sub(r'(?:link:)?(https?://[^\s\[]+)\[([^\]]*)\]', r'\2', value)
    value = re.sub(r'(?<![\w*`_])([*_`]{1,3})([^*`\n]+?)\1(?![\w*`_])', r'\2', value).replace('```', '').replace('``', '').replace("''", '')
    value = re.sub(r'\{[^}]*\}', '', value)
    value = re.sub(r'^[-+] ', '', re.sub(r'\s+', ' ', value).strip())
    out = ''
    for sentence in re.split(r'(?<=[a-z\)\'"0-9]\.)\s+(?=[A-Z])', value):
        if out and len(out) + len(sentence) > LONGEST: break
        out = f'{out} {sentence}'.strip()
    return out.rstrip('.') if out else None

def value(item, positional=False):
    out = {'name': item['value'] or item['name']}
    if len(out['name']) > 60 or re.search(r'[\[\]=,]', out['name']): out['name'] = item['dest'].upper() if item.get('dest') else item['name']
    if len(out['name']) > 60: out['name'] = 'VALUE'
    if REMOTE.search(out['name']) and not LOCAL.search(item.get('description') or ''): out['values'] = []
    choices = item.get('choices') or []
    if isinstance(choices, dict): choices = [{'name': k, **({'about': text(v)} if text(v) else {})} for k, v in choices.items()]
    if choices: out['choices'] = [choice if isinstance(choice, dict) else str(choice) for choice in choices if choice != '']
    if item.get('nargs') in ('+', '*', '...'): out['many'] = True
    if item.get('nargs') in ('?', '*', '...') or positional and not item.get('is_required'): out['optional'] = True
    return out

def convert(node, flags, top=False):
    out = {}
    about = text(node.get('capsule'))
    if about: out['about'] = about
    options, listed = {}, set()
    for key, flag in node.get('flags', {}).items():
        if isinstance(flag, int): flag = flags[flag]
        if flag.get('is_hidden') or key.startswith('---'): continue
        if flag.get('is_global') and not top: continue
        names = [flag['name'], *(name for name in flag.get('alternative_names') or [] if name != flag['name'])]
        names = [name for name in names if name not in listed]
        if not names: continue
        listed.update(names)
        entry = {}
        words = text(flag.get('description'))
        if words: entry['about'] = words
        if top: entry['inherited'] = True
        if flag.get('type') != 'bool' and flag.get('value'): entry['args'] = [value(flag)]
        if flag['name'] == '--flatten' or 'Append' in (flag.get('action') or ''): entry['repeat'] = True
        options[', '.join(names)] = entry
        if flag.get('type') == 'bool' and (flag.get('attr') or {}).get('inverted_synopsis') or flag.get('action') == 'StoreTrueFalseAction':
            opposite = f"--no-{flag['name'][2:]}"
            if opposite not in node['flags'] and opposite not in listed:
                listed.add(opposite)
                options[opposite] = {'about': f"Turn off {flag['name']}", **({'inherited': True} if top else {})}
    if options: out['options'] = options
    args = []
    for item in node.get('positionals') or []:
        stack = [item]
        while stack:
            one = stack.pop(0)
            if one.get('is_hidden'): continue
            if one.get('is_group'): stack[:0] = one.get('arguments', []); continue
            arg = value(one, True)
            words = text(one.get('description'))
            if words: arg['about'] = words
            args.append(arg)
    if args: out['args'] = args
    children = {name: convert(child, flags) for name, child in node.get('commands', {}).items() if not child.get('is_hidden')}
    if children: out['commands'] = children
    return out

folder = tempfile.mkdtemp()
subprocess.run(['gcloud', 'meta', 'cli-trees', 'update', '--commands=gcloud', f'--directory={folder}', '--force', '--skip-completions', '--quiet'], check=True, stdout=sys.stderr)
tree = json.load(open(f'{folder}/gcloud.json'))
root = convert(tree, tree['SERIALIZED_FLAG_LIST'], True)
json.dump({'name': 'gcloud', **root}, sys.stdout)
