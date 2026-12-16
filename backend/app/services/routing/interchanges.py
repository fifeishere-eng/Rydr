"""
Lagos Interchange Metadata & Transfer Guidance Directory.

Enriches multi-route transit hubs with bay/concourse orientation, visible landmarks,
and mode-specific transfer instructions without requiring database schema migrations.
Also dynamically computes live connecting modes & routes from the active MultiDiGraph.
"""

from typing import Any, Dict, List, Optional, Set, Union
import networkx as nx
from app.services.routing.path_metrics import is_disputed_edge

INTERCHANGE_DIRECTORY: Dict[str, Dict[str, Any]] = {
    "lag-oshodi": {
        "hub_role": "major_interchange",
        "bay_layout": "Oshodi Transport Interchange Terminals 1–3 bridge BRT shelters with Agege Motor Rd & Apapa-Oshodi Danfo parks.",
        "safety_landmark": "Overhead pedestrian skywalk linking Terminals 1, 2 & 3.",
        "mode_tips": {
            "brt": "Follow signs inside Terminal 1/2 to the fenced LAMATA BRT boarding bays.",
            "danfo": "Use the Terminal skywalk toward Bolade or Mainland loading bays along Agege Motor Rd.",
            "bus": "Look for Lagos Ride / LBSL marked Island bays beside Terminal 2.",
        },
    },
    "lag-cms": {
        "hub_role": "major_interchange",
        "bay_layout": "CMS / Marina concourse serves Mainland BRT, Eko Bridge Danfo parks, and Victoria Island–Lekki buses.",
        "safety_landmark": "CMS Underbridge / Marina Blue Rail frontage.",
        "mode_tips": {
            "brt": "Board inside the fenced LAMATA BRT terminal lane facing Marina.",
            "danfo": "Board VI / Lekki / Obalende Danfo at the Marina outer-loop loading bay.",
            "keke": "Short-hop Lagos Island Keke queue just off Outer Marina.",
        },
    },
    "lag-tbs": {
        "hub_role": "major_interchange",
        "bay_layout": "Tafawa Balewa Square terminal connects Ikorodu/Oshodi BRT terminus with Obalende & VI Island feeders.",
        "safety_landmark": "TBS main bus concourse opposite Race Course gates.",
        "mode_tips": {
            "brt": "Enter the marked LAMATA BRT terminus bays inside the TBS complex.",
            "keke": "Wait at the Obalende / Island loop Keke stand outside the eastern gate.",
            "danfo": "Check roof boards for Obalende, Falomo, or Victoria Island along Awolowo Rd approach.",
        },
    },
    "lag-obalende": {
        "hub_role": "major_interchange",
        "bay_layout": "Obalende Underbridge separates Ikoyi/VI/Ajah express parks from Third Mainland & Yaba Danfo bays.",
        "safety_landmark": "Obalende flyover underpass & Ring Road intersection.",
        "mode_tips": {
            "danfo": "Ask conductors for exact Victoria Island (Adeola Odeku vs Akin Adesola) or Lekki bays under the bridge.",
            "bus": "Board LBSL buses along the Third Mainland ramp side.",
            "shuttle": "Board Ikoyi–VI commuter shuttles near the Falomo approach exit.",
        },
    },
    "lag-yaba": {
        "hub_role": "major_interchange",
        "bay_layout": "Yaba Bus Terminal links Tejuosho Rail, Herbert Macaulay Danfo parks, and Akoka/Surulere Keke stands.",
        "safety_landmark": "Yaba Railway Station / Yabatech frontage.",
        "mode_tips": {
            "keke": "UNILAG / Akoka and Stadium Surulere Keke line up beside the Yaba market road edge.",
            "shuttle": "Wait at the marked UNILAG / campus shuttle bay facing University Rd.",
            "danfo": "Mainland / CMS Danfo load along Herbert Macaulay Way.",
        },
    },
    "lag-jibowu": {
        "hub_role": "corridor_transfer",
        "bay_layout": "Jibowu connects Ikorodu Road BRT lanes directly with Yaba–Oshodi cross-town Danfo stops.",
        "safety_landmark": "Jibowu overhead flyover & Ikorodu Road BRT shelter.",
        "mode_tips": {
            "brt": "Use the center-lane pedestrian crossing to the enclosed Ikorodu Rd BRT shelter.",
            "danfo": "Board roadside at Jibowu park under the flyover for Yaba, Oshodi, or Obalende.",
        },
    },
    "lag-anthony": {
        "hub_role": "major_interchange",
        "bay_layout": "Anthony Interchange bridges Ikorodu Road BRT stations with the Gbagada / Oworonshoki Expressway corridor.",
        "safety_landmark": "Anthony pedestrian footbridge over Ikorodu Road.",
        "mode_tips": {
            "brt": "Cross via the footbridge to the center Ikorodu Rd BRT shelter.",
            "danfo": "Walk down the ramp toward Oworonshoki Expressway for Gbagada Phase 2 / Charly Boy Danfo.",
            "keke": "Local Anthony–Gbagada estate Keke wait beside the service lane.",
        },
    },
    "lag-maryland": {
        "hub_role": "major_interchange",
        "bay_layout": "Maryland Underbridge joins Ikorodu Rd BRT lanes with Mobolaji Bank Anthony feeders to Ikeja & GRA.",
        "safety_landmark": "Maryland Mall & Independence Tunnel underpass.",
        "mode_tips": {
            "brt": "Use the pedestrian bridge onto the Ikorodu Rd BRT platform.",
            "keke": "Board Ikeja-bound Keke along the Mobolaji Bank Anthony slip road.",
            "danfo": "Confirm Ikeja Underbridge or GRA routing before boarding at the underpass.",
        },
    },
    "lag-ikeja": {
        "hub_role": "major_interchange",
        "bay_layout": "Ikeja Bus Terminal links Awolowo Way / Alausa feeders, Ikeja Along expressway buses, and Oshodi corridors.",
        "safety_landmark": "Ikeja Rail Overpass & Computer Village underbridge.",
        "mode_tips": {
            "keke": "Alausa, Allen Avenue, and GRA Keke queue near the Obafemi Awolowo Way exit.",
            "danfo": "Check destination boards for Oshodi, Berger, or Allen–Maryland under the bridge.",
        },
    },
    "lag-ojota": {
        "hub_role": "major_interchange",
        "bay_layout": "Ojota New Garage connects Ikorodu Rd BRT with Lagos-Ibadan Expressway buses toward Berger & Magodo.",
        "safety_landmark": "Ojota pedestrian footbridge & New Garage entrance.",
        "mode_tips": {
            "brt": "Use the Ojota footbridge directly into the BRT station concourse.",
            "danfo": "Board Berger / Magodo Danfo on the Ibadan Expressway slip bay.",
        },
    },
    "lag-ketu": {
        "hub_role": "corridor_transfer",
        "bay_layout": "Ketu Bus Stop connects Ikorodu Rd BRT with Ikosi / CMD Road & Magodo Phase 2 local feeders.",
        "safety_landmark": "Ketu overhead pedestrian bridge & Ikosi Road junction.",
        "mode_tips": {
            "brt": "Enter the BRT shelter from the Ketu footbridge.",
            "keke": "Ikosi / CMD Road / Shangisha Keke load just off the Ikosi Road service turn.",
        },
    },
    "lag-berger": {
        "hub_role": "major_interchange",
        "bay_layout": "Ojodu Berger Bus Terminal serves Lagos-Ibadan Expressway interchanges, Magodo Gates, Ikeja, and Oshodi.",
        "safety_landmark": "Berger enclosed terminal & pedestrian footbridge.",
        "mode_tips": {
            "keke": "Magodo Phase 1/2 & Isheri local Keke load beside the Berger frontage park.",
            "danfo": "Board inside the marked terminal bays for Ikeja, Oshodi, or Ojota.",
        },
    },
    "lag-mile2": {
        "hub_role": "major_interchange",
        "bay_layout": "Mile 2 Interchange links Badagry Expressway, Festac link road, and Oshodi/Apapa-CMS express corridors.",
        "safety_landmark": "Mile 2 Blue Line / overhead loop interchange.",
        "mode_tips": {
            "keke": "Board Festac First Gate & 23 Road Keke along the Festac link slip road.",
            "danfo": "Confirm Oshodi vs Costain/CMS under the Mile 2 loop.",
        },
    },
    "lag-ojuelegba": {
        "hub_role": "corridor_transfer",
        "bay_layout": "Ojuelegba Underbridge connects Oshodi-Surulere-CMS buses with Yaba / Tejuosho and Bode Thomas feeders.",
        "safety_landmark": "Ojuelegba flyover underpass intersection.",
        "mode_tips": {
            "brt": "Use the center BRT shelter along Western Avenue.",
            "keke": "Take Lawanson / Bode Thomas Keke off the side road bays.",
        },
    },
    "lag-vi": {
        "hub_role": "major_interchange",
        "bay_layout": "Adeola Odeku / VI connects Island Danfo, Ajah-Lekki corridors, and Ikoyi–VI commuter shuttles.",
        "safety_landmark": "Adeola Odeku / Akin Adesola junction.",
        "mode_tips": {
            "shuttle": "Board marked corporate/estate shuttles at the Adeola Odeku lay-by.",
            "danfo": "Express Danfo toward CMS, Obalende, or Lekki-Ajah stop along Ahmadu Bello / Akin Adesola.",
        },
    },
    "lag-lekki1": {
        "hub_role": "corridor_transfer",
        "bay_layout": "Lekki Phase 1 Gate connects Lekki-Epe Express buses with Admiralty Way estate Keke & Ikoyi Link shuttles.",
        "safety_landmark": "Admiralty Way toll-gate roundabout.",
        "mode_tips": {
            "keke": "Board Admiralty Way / Maroko estate Keke just inside Lekki Phase 1 gate.",
            "shuttle": "Look for Ikoyi Link / VI shuttles by the Admiralty roundabout.",
        },
    },
    "lag-ajah": {
        "hub_role": "major_interchange",
        "bay_layout": "Ajah Jubilee Bridge park connects Island express buses with Chevron & Sangotedo corridors.",
        "safety_landmark": "Ajah Jubilee flyover underbridge.",
        "mode_tips": {
            "danfo": "Confirm Sangotedo / Abijo vs Lekki Phase 1 / CMS under the Jubilee Bridge.",
        },
    },
    "lag-alausa-icm": {
        "hub_role": "estate_gateway",
        "bay_layout": "Alausa / Ikeja City Mall entrance connects Obafemi Awolowo Way Keke and Danfo links into Ikeja & Opebi.",
        "safety_landmark": "Ikeja City Mall front pedestrian exit on Obafemi Awolowo Way.",
        "mode_tips": {
            "keke": "Wait along the Obafemi Awolowo Way kerbside outside ICM main gate for Allen / Ikeja Terminal.",
        },
    },
    "lag-unilag-gate": {
        "hub_role": "campus_hub",
        "bay_layout": "UNILAG Main Gate (Akoka) bridges internal campus shuttles with Yaba / Tejuosho / Jibowu Keke & Danfo feeders.",
        "safety_landmark": "UNILAG Main Gate security arch & University Road frontage.",
        "mode_tips": {
            "shuttle": "Internal campus shuttles to Senate / Lagoon Front load inside the Main Gate concourse.",
            "keke": "Board Abule Oja / Yaba / Tejuosho Keke immediately outside the Main Gate.",
        },
    },
}

VERIFICATION_LABELS: Dict[str, str] = {
    "verified": "Verified service",
    "provider_supplied": "Operator / feed data",
    "estimated": "Estimated route",
    "community_submitted": "Community-submitted feeder",
    "unverified": "Unverified route",
    "mixed": "Mixed verification sources",
}


def compute_stop_connectivity(
    graph: Union[nx.DiGraph, nx.MultiDiGraph], stop_id: str
) -> Dict[str, Any]:
    """Computes live connecting modes and distinct route count around a graph node."""
    if graph is None or stop_id not in graph:
        return {"modes": [], "route_count": 0}

    is_multi = isinstance(graph, nx.MultiDiGraph)
    out_iter = graph.out_edges(stop_id, keys=True, data=True) if is_multi else graph.out_edges(stop_id, data=True)
    in_iter = graph.in_edges(stop_id, keys=True, data=True) if is_multi else graph.in_edges(stop_id, data=True)

    modes: Set[str] = set()
    routes: Set[str] = set()
    for edges_iter in (out_iter, in_iter):
        for edge_tuple in edges_iter:
            data = edge_tuple[-1]
            if is_disputed_edge(data):
                continue
            mode = str(data.get("mode") or "walk").strip().lower()
            if mode == "walk":
                continue
            modes.add(mode)
            rid = data.get("route_id")
            if rid:
                routes.add(str(rid))

    mode_order = ["brt", "bus", "shuttle", "danfo", "keke", "ferry"]
    sorted_modes = sorted(modes, key=lambda m: mode_order.index(m) if m in mode_order else 99)
    return {"modes": sorted_modes, "route_count": len(routes)}


def describe_interchange_hub(
    graph: Union[nx.DiGraph, nx.MultiDiGraph],
    stop_id: str,
    stop_name: str,
    from_mode: Optional[str] = None,
    to_mode: Optional[str] = None,
) -> Dict[str, Any]:
    """
    Produces structured Lagos interchange context for transfer legs and stop discovery.
    """
    entry = INTERCHANGE_DIRECTORY.get(stop_id, {})
    conn = compute_stop_connectivity(graph, stop_id)
    node_data = graph.nodes[stop_id] if graph is not None and stop_id in graph else {}
    stop_type = str(node_data.get("type") or "stop").strip().lower()

    is_interchange = bool(entry) or conn["route_count"] >= 2 or len(conn["modes"]) >= 2 or stop_type in ("terminal", "hub", "interchange")
    hub_role = entry.get("hub_role") or (
        "major_interchange" if conn["route_count"] >= 3 else ("corridor_transfer" if is_interchange else "stop")
    )

    to_key = (to_mode or "").strip().lower()
    mode_tips = entry.get("mode_tips") or {}
    transfer_tip = mode_tips.get(to_key)
    if not transfer_tip and to_key and to_key != "walk":
        mode_label = "Keke Napep" if to_key == "keke" else to_key.upper() if to_key == "brt" else to_key.title()
        transfer_tip = f"Confirm {mode_label} boarding bay at {stop_name} before boarding."

    return {
        "stop_id": stop_id,
        "stop_name": stop_name,
        "is_interchange": is_interchange,
        "hub_role": hub_role,
        "connecting_modes": conn["modes"],
        "connecting_route_count": conn["route_count"],
        "bay_layout": entry.get("bay_layout"),
        "safety_landmark": entry.get("safety_landmark"),
        "transfer_tip": transfer_tip,
    }


def summarize_verification_statuses(statuses: List[str]) -> Dict[str, Any]:
    """
    Summarizes transit-leg verification statuses conservatively without ever promoting
    estimated, community_submitted, or unverified data to `verified`.
    """
    cleaned = [str(s or "estimated").strip().lower() for s in statuses if str(s or "").strip()]
    if not cleaned:
        return {
            "verification_status": "estimated",
            "verification_statuses": [],
            "verification_summary": VERIFICATION_LABELS["estimated"],
            "has_unverified_or_community": False,
        }

    unique = list(dict.fromkeys(cleaned))
    agg = unique[0] if len(unique) == 1 else "mixed"
    has_caution = any(s in ("community_submitted", "unverified", "estimated") for s in unique)
    if len(unique) == 1:
        summary = VERIFICATION_LABELS.get(agg, agg.replace("_", " ").title())
    else:
        labels = [VERIFICATION_LABELS.get(s, s.replace("_", " ").title()) for s in unique]
        summary = " + ".join(labels)

    return {
        "verification_status": agg,
        "verification_statuses": unique,
        "verification_summary": summary,
        "has_unverified_or_community": has_caution,
    }
